/**
 * [launch] The shop app's "Your drivers" (UX_MOBILE §7.3 S23 and Home's row; API_CONTRACT §7.3
 * `GET /distributor/drivers`). The owner, 2026-12-11: "The shop app should see the drivers on map like live location
 * where shop's drivers are."
 *
 * - ORD-025: Home's row names the drivers with the shop's work (its orders from the office's assignment, since
 *   2026-12-12; its refills on the road) and opens S23. S23 lists each one with the shop's orders and refills they
 *   have, how fresh their location is and how far they are; with the Maps key a map sits above the list (a pin per
 *   driver whose location shows, the store's pin), without it the list alone and no map code runs. The phone keeps
 *   the server's 3 minutes between polls, and the position never leaves the app.
 * - UXQ-038: the copy passes the Definition of simple's word rules.
 *
 * The phone has no UI test runner: the pure model (drivers/driversModel.ts) runs here with the English copy of
 * `i18n/en`, and the screens are read as syntax trees, as the other mobile specs do.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { DistributorDriverDto, DistributorDriversDto } from '@smartfleet/shared-types';

const MOBILE_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'src');
const API_SRC = path.resolve(__dirname, '..', '..', '..', 'src');
const SHOP = path.join(MOBILE_SRC, 'screens', 'distributor');

/* eslint-disable @typescript-eslint/no-var-requires */
const { en } = require(path.join(MOBILE_SRC, 'i18n', 'en', 'index.ts')) as typeof import('../../../../mobile/src/i18n/en');
const model = require(path.join(SHOP, 'drivers', 'driversModel.ts')) as typeof import('../../../../mobile/src/screens/distributor/drivers/driversModel');
const { shopKeys } = require(path.join(SHOP, 'shared', 'keys.ts')) as typeof import('../../../../mobile/src/screens/distributor/shared/keys');
/* eslint-enable @typescript-eslint/no-var-requires */

// ---- The English copy, read as i18next (v3 plurals) reads it -------------------------------------

type Params = Record<string, unknown>;

function lookup(key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), en);
}

/** `t(key, params)` over the shop's English resources: `_plural` for any count but 1, `{{name}}` filled in. */
function tr(key: string, params: Params = {}): string {
  let text = lookup(key);
  if (typeof params.count === 'number' && params.count !== 1) {
    const plural = lookup(`${key}_plural`);
    if (typeof plural === 'string') text = plural;
  }
  if (typeof text !== 'string') throw new Error(`no English for ${key}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!(name in params)) throw new Error(`${key} needs {{${name}}}`);
    return String(params[name]);
  });
}
// The model takes i18next's TFunction; this stand-in reads the same resources.
const t = tr as unknown as Parameters<typeof model.orderLine>[0];

const words = (text: string) => text.replace(/\{\{\w+\}\}/g, '').split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length;

// ---- Source reads (the TypeScript parser, as the other mobile specs; CRLF checkouts read as LF) -----

function read(relative: string): string {
  return fs.readFileSync(path.join(MOBILE_SRC, relative), 'utf8').replace(/\r\n/g, '\n');
}

function parse(relative: string): ts.SourceFile {
  return ts.createSourceFile(path.join(MOBILE_SRC, relative), read(relative), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function findAll<T extends ts.Node>(root: ts.Node, test: (node: ts.Node) => node is T): T[] {
  const out: T[] = [];
  const visit = (node: ts.Node): void => {
    if (test(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

type JsxTag = ts.JsxSelfClosingElement | ts.JsxOpeningElement;

function jsx(root: ts.Node, tag: string): JsxTag[] {
  const isTag = (node: ts.Node): node is JsxTag => ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node);
  return findAll(root, isTag).filter((node) => node.tagName.getText() === tag);
}

/** The text of `name={…}` (the expression) or `name="…"` (the string). */
function attr(element: JsxTag, name: string): string | undefined {
  const property = element.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
  const init = property?.initializer;
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init.text;
  return ts.isJsxExpression(init) ? init.expression?.getText() : undefined;
}

/** The JSX conditions an element sits under (`cond ? <X/> : …`, `cond && <X/>`), innermost first. */
function conditionsAround(node: ts.Node): string[] {
  const out: string[] = [];
  let current: ts.Node | undefined = node.parent;
  let child: ts.Node = node;
  while (current) {
    if (ts.isConditionalExpression(current) && current.whenTrue === child) out.push(current.condition.getText());
    if (ts.isConditionalExpression(current) && current.whenFalse === child) out.push(`!(${current.condition.getText()})`);
    if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) out.push(current.left.getText());
    child = current;
    current = current.parent;
  }
  return out;
}

/** Rendered only when the APK has the Maps key: a condition around it is `MAPS_ENABLED` or starts `MAPS_ENABLED &&`. */
const underMapsKey = (node: ts.Node) => conditionsAround(node).some((condition) => /^MAPS_ENABLED(\s*&&|$)/.test(condition));

/** The name of the function declaration a node sits in. */
function enclosingFunctionName(node: ts.Node): string | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isFunctionDeclaration(current)) current = current.parent;
  return current?.name?.text;
}

function functionNamed(source: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const found = findAll(source, ts.isFunctionDeclaration).find((fn) => fn.name?.text === name);
  if (!found) throw new Error(`no function ${name}`);
  return found;
}

/** The initializer of `const <name> = …` anywhere under `root`. */
function constValue(root: ts.Node, name: string): ts.Expression {
  const found = findAll(root, ts.isVariableDeclaration).find((d) => d.name.getText() === name && d.initializer);
  if (!found?.initializer) throw new Error(`no const ${name}`);
  return found.initializer;
}

/** The object literal passed to the `useQuery` call whose `queryKey` is `key`. */
function queryOptions(root: ts.Node, key: string): ts.ObjectLiteralExpression {
  const found = findAll(root, ts.isCallExpression)
    .filter((call) => call.expression.getText() === 'useQuery')
    .map((call) => call.arguments[0])
    .find((arg): arg is ts.ObjectLiteralExpression => !!arg && ts.isObjectLiteralExpression(arg) && option(arg, 'queryKey')?.getText() === key);
  if (!found) throw new Error(`no useQuery with queryKey ${key}`);
  return found;
}

function option(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const property = object.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name);
  return property?.initializer;
}

// ---- Fixtures --------------------------------------------------------------------------------------

const FETCHED = Date.UTC(2026, 11, 11, 11, 12); // 4:12 pm in Karachi
const STORE = { lat: 31.52, lng: 74.35 };

function driver(overrides: Partial<DistributorDriverDto> = {}): DistributorDriverDto {
  return {
    id: 'driver-kashif',
    name: 'Kashif',
    phone: '+923001234567',
    position: { lat: 31.5235, lng: 74.2235, ageSeconds: 5 },
    orders: [{ id: 'order-142', shortCode: 'AG-0142', customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: 2100 }],
    refills: [],
    ...overrides,
  };
}

const KASHIF = driver();
const IMRAN = driver({
  id: 'driver-imran',
  name: 'Imran',
  phone: '+923007654321',
  position: null,
  orders: [],
  refills: [{ id: 'refill-7', shortCode: 'AG-R007', stage: 'AT_STATION', distanceM: null }],
});
const view = (...drivers: DistributorDriverDto[]): DistributorDriversDto => ({ store: STORE, drivers });

/** The same answer, read `seconds` after it came. */
const later = (seconds: number) => FETCHED + seconds * 1000;

/** Seconds after the answer at which Kashif's 5 s old report reaches 180 s. */
const DOT_AGE_LEFT = 175;

// ===================================================================================================

describe('ORD-025 Home\'s "Your drivers" row names the drivers with the shop\'s work', () => {
  it('ORD-025 the Home line: nobody hides the row, then "Kashif", "Kashif and Imran", "Kashif and 2 more"', () => {
    expect(model.homeDriversLine(t, [])).toBeNull();
    expect(model.homeDriversLine(t, [KASHIF])).toBe('Kashif');
    expect(model.homeDriversLine(t, [KASHIF, IMRAN])).toBe('Kashif and Imran');
    expect(model.homeDriversLine(t, [KASHIF, IMRAN, driver({ id: 'driver-bilal', name: 'Bilal' })])).toBe('Kashif and 2 more');
  });
});

describe('ORD-025 S23 rows: the shop\'s work each driver has, how far they are and how fresh their location is', () => {
  const order = KASHIF.orders[0];

  it('ORD-025 an order on the way, the stages from the assignment with their chip words, and a stage this build doesn\'t know', () => {
    expect(model.orderLine(t, order)).toBe('AG-0142 · On the way to Sana');
    // [owner, 2026-12-12] The server lists an order from the office's assignment: the 1.1.0 words already read it.
    expect(model.orderLine(t, { ...order, stage: 'DRIVER_ASSIGNED' })).toBe('AG-0142 · Sana · Driver assigned');
    expect(model.orderLine(t, { ...order, stage: 'LOADING' })).toBe('AG-0142 · Sana · Loading');
    expect(model.orderLine(t, { ...order, stage: 'PARKED' as never })).toBe('AG-0142 · Sana · Updating…');
  });

  it('ORD-025 a driver given the order but not yet loaded: the stage line, the distance while the dot shows, and the pin\'s callout', () => {
    const assigned = driver({ orders: [{ ...order, stage: 'DRIVER_ASSIGNED' }] });
    expect(model.jobRows(t, assigned, FETCHED, FETCHED)).toEqual([
      { kind: 'order', id: 'order-142', title: 'AG-0142 · Sana · Driver assigned', subtitle: 'About 2 km from Sana' },
    ]);
    expect(model.mapPins(t, view(assigned), FETCHED, FETCHED)).toEqual([
      { id: 'driver-kashif', name: 'Kashif', lat: 31.5235, lng: 74.2235, line: 'AG-0142 · Sana · Driver assigned' },
    ]);
    expect(model.homeDriversLine(t, [assigned])).toBe('Kashif');
  });

  it('ORD-025 the three refill lines on the road, with the chip words, and a stage this build doesn\'t know', () => {
    const refill = IMRAN.refills[0];
    expect(model.refillLine(t, { ...refill, stage: 'PICKED_UP' })).toBe('Refill AG-R007 · Empties picked up');
    expect(model.refillLine(t, refill)).toBe('Refill AG-R007 · At the station');
    expect(model.refillLine(t, { ...refill, stage: 'COMING_BACK' })).toBe('Refill AG-R007 · Coming back');
    expect(model.refillLine(t, { ...refill, stage: 'WAITING' as never })).toBe('Refill AG-R007 · Updating…');
  });

  it('ORD-025 distances: under 1 km, then whole km, to the store for a refill, and none without a distance', () => {
    const sana = { customer: 'Sana' };
    expect(model.distanceText(t, 0, sana)).toBe('Under 1 km from Sana');
    expect(model.distanceText(t, 999, sana)).toBe('Under 1 km from Sana');
    expect(model.distanceText(t, 1000, sana)).toBe('About 1 km from Sana');
    expect(model.distanceText(t, 1400, sana)).toBe('About 1 km from Sana');
    expect(model.distanceText(t, 2600, sana)).toBe('About 3 km from Sana');
    expect(model.distanceText(t, 900, 'store')).toBe('Under 1 km from your store');
    expect(model.distanceText(t, 5000, 'store')).toBe('About 5 km from your store');
    expect(model.distanceText(t, null, sana)).toBeNull();
    expect(model.distanceText(t, null, 'store')).toBeNull();
  });

  it('ORD-025 freshness at 0, 59, 60 and 150 s; it ages between polls; "No location right now" without a position', () => {
    const at = (ageSeconds: number) => driver({ position: { lat: 31.5235, lng: 74.2235, ageSeconds } });
    expect(model.freshnessText(t, at(0), FETCHED, FETCHED)).toBe('Updated just now');
    expect(model.freshnessText(t, at(59), FETCHED, FETCHED)).toBe('Updated just now');
    expect(model.freshnessText(t, at(60), FETCHED, FETCHED)).toBe('Updated 1 min ago');
    expect(model.freshnessText(t, at(150), FETCHED, FETCHED)).toBe('Updated 2 min ago');
    // 30 s old when it came, read 45 s later: 75 s.
    expect(model.freshnessText(t, at(30), FETCHED, later(45))).toBe('Updated 1 min ago');
    // A clock read just before the answer came never makes it younger.
    expect(model.freshnessText(t, at(30), FETCHED, FETCHED - 10_000)).toBe('Updated just now');
    expect(model.freshnessText(t, IMRAN, FETCHED, FETCHED)).toBe('No location right now');
  });

  it('ORD-025 no dot and no distance once the report is 180 s old, counting the time since the answer (also offline)', () => {
    const kashif = driver({ position: { lat: 31.5235, lng: 74.2235, ageSeconds: 120 } });
    expect(model.dotOf(kashif, FETCHED, later(59))).toEqual({ lat: 31.5235, lng: 74.2235 });
    expect(model.jobRows(t, kashif, FETCHED, later(59))[0].subtitle).toBe('About 2 km from Sana');
    // 120 s old when it came, 60 s since: 180 s, the server's limit.
    expect(model.dotOf(kashif, FETCHED, later(60))).toBeNull();
    expect(model.freshnessText(t, kashif, FETCHED, later(60))).toBe('No location right now');
    expect(model.jobRows(t, kashif, FETCHED, later(60))).toEqual([{ kind: 'order', id: 'order-142', title: 'AG-0142 · On the way to Sana', subtitle: null }]);
    expect(model.mapPins(t, view(kashif), FETCHED, later(60))).toEqual([]);
  });

  it('ORD-025 the client keeps the server\'s 3 minutes: DOT_MAX_AGE_S is SHOP_POSITION_MAX_AGE_MINUTES × 60', () => {
    const server = fs.readFileSync(path.join(API_SRC, 'modules', 'orders', 'shop-drivers.ts'), 'utf8');
    const minutes = Number(/export const SHOP_POSITION_MAX_AGE_MINUTES = (\d+);/.exec(server)?.[1]);
    expect(minutes).toBe(3);
    expect(model.DOT_MAX_AGE_S).toBe(60 * minutes);
  });

  it('ORD-025 the header reads as one element: "Kashif, Updated just now"; "Imran, No location right now"', () => {
    expect(model.rowLabel(t, KASHIF, FETCHED, later(70))).toBe('Kashif, Updated 1 min ago');
    expect(model.rowLabel(t, KASHIF, FETCHED, FETCHED)).toBe('Kashif, Updated just now');
    expect(model.rowLabel(t, IMRAN, FETCHED, FETCHED)).toBe('Imran, No location right now');
  });

  it('ORD-025 a driver\'s rows in the server\'s order, orders first, each with its distance while his dot shows', () => {
    const busy = driver({
      orders: [
        { id: 'order-142', shortCode: 'AG-0142', customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: 2100 },
        { id: 'order-143', shortCode: 'AG-0143', customerName: 'Bilal', stage: 'ON_THE_WAY', distanceM: 4800 },
      ],
      refills: [{ id: 'refill-7', shortCode: 'AG-R007', stage: 'COMING_BACK', distanceM: 700 }],
    });
    expect(model.jobRows(t, busy, FETCHED, FETCHED)).toEqual([
      { kind: 'order', id: 'order-142', title: 'AG-0142 · On the way to Sana', subtitle: 'About 2 km from Sana' },
      { kind: 'order', id: 'order-143', title: 'AG-0143 · On the way to Bilal', subtitle: 'About 5 km from Bilal' },
      { kind: 'refill', id: 'refill-7', title: 'Refill AG-R007 · Coming back', subtitle: 'Under 1 km from your store' },
    ]);
    // Without a position: the same rows, no distance.
    expect(model.jobRows(t, IMRAN, FETCHED, FETCHED)).toEqual([{ kind: 'refill', id: 'refill-7', title: 'Refill AG-R007 · At the station', subtitle: null }]);
  });
});

describe('ORD-025 S23 map (Maps-key build): pins and camera', () => {
  it('ORD-025 regionFor: one point at the order card\'s zoom, two points centred with 1.5 × their span', () => {
    expect(model.regionFor([STORE])).toEqual({ latitude: 31.52, longitude: 74.35, latitudeDelta: 0.03, longitudeDelta: 0.03 });
    const far = model.regionFor([STORE, { lat: 31.6, lng: 74.25 }]);
    expect(far.latitude).toBeCloseTo(31.56, 10);
    expect(far.longitude).toBeCloseTo(74.3, 10);
    expect(far.latitudeDelta).toBeCloseTo(0.08 * 1.5, 10);
    expect(far.longitudeDelta).toBeCloseTo(0.1 * 1.5, 10);
    // Close together: never tighter than 0.03.
    const near = model.regionFor([STORE, { lat: 31.521, lng: 74.351 }]);
    expect([near.latitudeDelta, near.longitudeDelta]).toEqual([0.03, 0.03]);
    expect(model.FOCUS_DELTA).toBe(0.03);
  });

  it('ORD-025 the fit holds the store and every dot; a focus follows its driver; "free" aims nowhere', () => {
    const both = view(KASHIF, IMRAN);
    // Imran has no dot: the fit is the store and Kashif.
    expect(model.cameraTarget('all', both, FETCHED, FETCHED)).toEqual(model.regionFor([STORE, { lat: 31.5235, lng: 74.2235 }]));
    expect(model.fitAll(both, FETCHED, FETCHED)).toEqual(model.cameraTarget('all', both, FETCHED, FETCHED));
    expect(model.cameraTarget({ driverId: 'driver-kashif' }, both, FETCHED, FETCHED)).toEqual({
      latitude: 31.5235,
      longitude: 74.2235,
      latitudeDelta: 0.03,
      longitudeDelta: 0.03,
    });
    expect(model.cameraTarget('free', both, FETCHED, FETCHED)).toBeNull();
    // Nobody with a dot: the store alone.
    expect(model.cameraTarget('all', view(IMRAN), FETCHED, FETCHED)).toEqual(model.regionFor([STORE]));
  });

  it('ORD-025 settleMode drops a focus whose driver lost his dot or left, and any mode once nobody is listed', () => {
    const focus = { driverId: 'driver-kashif' } as const;
    const both = view(KASHIF, IMRAN);
    expect(model.settleMode(focus, both, FETCHED, FETCHED)).toBe(focus);
    expect(model.settleMode('free', both, FETCHED, FETCHED)).toBe('free');
    expect(model.settleMode('all', both, FETCHED, FETCHED)).toBe('all');
    // His dot hid (3 minutes, by the clock), he left the list, or the shop's focus was on a driver without one.
    expect(model.settleMode(focus, both, FETCHED, later(DOT_AGE_LEFT))).toBe('all');
    expect(model.settleMode(focus, view(IMRAN), FETCHED, FETCHED)).toBe('all');
    expect(model.settleMode({ driverId: 'driver-imran' }, both, FETCHED, FETCHED)).toBe('all');
    // Nobody listed: no map, and the next one opens on the fit.
    expect(model.settleMode('free', view(), FETCHED, FETCHED)).toBe('all');
    expect(model.settleMode('free', undefined, 0, FETCHED)).toBe('all');
  });

  it('ORD-025 pins only for drivers whose dot shows, each with his first row as the callout', () => {
    const busy = driver({ orders: [], refills: [{ id: 'refill-8', shortCode: 'AG-R008', stage: 'PICKED_UP', distanceM: 1200 }] });
    expect(model.mapPins(t, view(KASHIF, IMRAN), FETCHED, FETCHED)).toEqual([
      { id: 'driver-kashif', name: 'Kashif', lat: 31.5235, lng: 74.2235, line: 'AG-0142 · On the way to Sana' },
    ]);
    expect(model.mapPins(t, view(busy), FETCHED, FETCHED)[0].line).toBe('Refill AG-R008 · Empties picked up');
  });

  it('ORD-025 the camera moves only when its aim changed by about 11 m, or the mode changed', () => {
    const region = model.regionFor([STORE]);
    const key = model.cameraKey('all', region);
    expect(key).toBe('all|31.5200,74.3500,0.0300,0.0300');
    expect(model.cameraKey('all', { ...region, latitude: 31.52002 })).toBe(key);
    expect(model.cameraKey('all', { ...region, latitude: 31.5202 })).not.toBe(key);
    expect(model.cameraKey({ driverId: 'driver-kashif' }, region)).toBe('driver:driver-kashif|31.5200,74.3500,0.0300,0.0300');
    expect(model.cameraKey('free', null)).toBeNull();
  });
});

describe('ORD-025 no map code without the Maps key, and the position never leaves the app', () => {
  const screen = parse('screens/distributor/drivers/DriversScreen.tsx');
  const text = read('screens/distributor/drivers/DriversScreen.tsx');

  it('ORD-025 every MapView and Marker is in DriversMap, which renders only under MAPS_ENABLED, as the map\'s skeleton', () => {
    const mapTags = [...jsx(screen, 'MapView'), ...jsx(screen, 'Marker')];
    expect(mapTags.length).toBeGreaterThanOrEqual(3);
    for (const tag of mapTags) expect(enclosingFunctionName(tag)).toBe('DriversMap');
    const maps = jsx(screen, 'DriversMap');
    expect(maps).toHaveLength(1);
    expect(underMapsKey(maps[0])).toBe(true);
    // The map's place while loading: no grey block in the build without the key either.
    const skeletons = jsx(screen, 'MapSkeleton');
    expect(skeletons).toHaveLength(1);
    expect(underMapsKey(skeletons[0])).toBe(true);
    // Only the map moves the camera.
    expect(text.match(/animateToRegion/g)).toHaveLength(1);
    expect(functionNamed(screen, 'DriversMap').getText()).toContain('animateToRegion');
    // The map comes from AppMap, like the other two screens with a map (mobile-launch-config checks the import).
    expect(text).toMatch(/^import MapView, \{ MAPS_ENABLED, Marker \} from '\.\.\/\.\.\/\.\.\/components\/AppMap';$/m);
  });

  it('ORD-025 a driver\'s map button shows only in the map build and only while his dot shows', () => {
    const buttons = jsx(screen, 'RowIconButton').filter((button) => attr(button, 'icon') === 'map');
    expect(buttons).toHaveLength(1);
    expect(underMapsKey(buttons[0])).toBe(true);
    expect(conditionsAround(buttons[0])[0]).toBe('MAPS_ENABLED && located');
    // [launch review] "While his dot shows" is the clock-aware dot (it hides at 3 minutes between polls and offline),
    // not the server's position: a button kept after the dot went would do nothing.
    expect(constValue(functionNamed(screen, 'DriverBlock'), 'located').getText()).toBe('dotOf(driver, fetchedAt, now) !== null');
    expect(attr(buttons[0], 'label')).toBe("t('home.drivers.showOnMap', { name: driver.name })");
  });

  it('ORD-025 no Google Maps buttons, no zoom buttons, a pin tap never moves the map, and no hand-off to another app', () => {
    const [map] = jsx(screen, 'MapView');
    expect(attr(map, 'toolbarEnabled')).toBe('false');
    // [launch review] Google reports a zoom-button move as its own, not the person's, so the camera would undo it; and
    // "Show all" sits in the buttons' corner. Pinch and double-tap still zoom, and count as the person's.
    expect(attr(map, 'zoomControlEnabled')).toBe('false');
    expect(attr(map, 'zoomEnabled')).toBeUndefined();
    expect(attr(map, 'moveOnMarkerPress')).toBe('false');
    expect(attr(map, 'onPanDrag')).toBe("() => onModeChange('free')");
    expect(attr(map, 'onRegionChangeComplete')).toMatch(/details\?\.isGesture\) onModeChange\('free'\)/);
    expect(text).not.toMatch(/\bLinking\b/);
    expect(text).not.toMatch(/google\.com\/maps|geo:|maps\.google/i);
    expect(text).not.toMatch(/react-native-maps/);
    // The store's pin is orange, the drivers' blue (green stays the order card's delivery spot).
    const pins = jsx(screen, 'Marker').map((marker) => attr(marker, 'pinColor'));
    expect(pins).toEqual(['colors.warning', 'colors.brand']);
  });

  it('ORD-025 the camera moves only once the map is ready: a fit that changed before then still moves it, once', () => {
    // [launch review] The native map drops a camera move until it is ready. The map's own effect, run with the
    // screen's values: nothing is sent, nor marked as sent, before onMapReady.
    const map = functionNamed(screen, 'DriversMap');
    expect(constValue(map, 'aimed').getText()).toBe('useRef<string | null>(key)');
    expect(findAll(map, ts.isVariableDeclaration).some((d) => d.name.getText() === '[ready, setReady]' && d.initializer?.getText() === 'useState(false)')).toBe(true);
    expect(attr(jsx(map, 'MapView')[0], 'onMapReady')).toBe('() => setReady(true)');
    const [effect] = findAll(map, ts.isCallExpression).filter((call) => call.expression.getText() === 'useEffect');
    expect(effect.arguments[1].getText()).toBe('[key, target, reduceMotion, ready]');
    const run = new Function(
      'target',
      'key',
      'ready',
      'reduceMotion',
      'aimed',
      'mapRef',
      'CAMERA_MS',
      `return (${effect.arguments[0].getText()})();`,
    ) as (target: unknown, key: string | null, ready: boolean, reduceMotion: boolean, aimed: { current: string | null }, mapRef: unknown, ms: number) => void;
    const sent: Array<[unknown, number]> = [];
    const mapRef = { current: { animateToRegion: (region: unknown, ms: number) => sent.push([region, ms]) } };
    const fit = (key: string) => ({ key, region: { key } });
    const opened = fit('all|31.5200,74.3500,0.0300,0.0300');
    const aimed = { current: opened.key as string | null };
    const render = (target: { key: string; region: unknown } | null, ready: boolean) =>
      run(target?.region ?? null, target?.key ?? null, ready, false, aimed, mapRef, 500);

    render(opened, false); // the first render: the map opens on this fit by itself
    const fresh = fit('all|31.5550,74.3500,0.1050,0.0300');
    render(fresh, false); // a fresh answer before the map is ready
    expect(sent).toEqual([]);
    expect(aimed.current).toBe(opened.key);
    render(fresh, true); // onMapReady
    expect(sent).toEqual([[fresh.region, 500]]);
    render(fresh, true); // the same fit again: no second move
    expect(sent).toHaveLength(1);
    render(null, true); // the person moved the map ('free')
    expect(aimed.current).toBeNull();
    render(fresh, true); // "Show all": the fit again
    expect(sent).toEqual([[fresh.region, 500], [fresh.region, 500]]);
    // A map that opened on the newest fit and is then ready doesn't move.
    const calm = { current: fresh.key as string | null };
    run(fresh.region, fresh.key, true, false, calm, mapRef, 500);
    expect(sent).toHaveLength(2);
  });

  it('ORD-025 every driver has a call button; his rows open the order or the refill; the header is one element', () => {
    const block = functionNamed(screen, 'DriverBlock');
    const calls = jsx(block, 'CallButton');
    expect(calls).toHaveLength(1);
    expect(conditionsAround(calls[0])).toEqual([]);
    expect(attr(calls[0], 'phone')).toBe('driver.phone');
    expect(attr(calls[0], 'label')).toBe("t('home.drivers.call', { name: driver.name })");
    const rows = jsx(block, 'ListRow');
    expect(rows).toHaveLength(1);
    expect(rows[0].getText()).toMatch(/\n\s+chevron\n/);
    expect(attr(rows[0], 'onPress')).toBe('() => onOpen(row)');
    expect(text).toMatch(/navigation\.navigate\('OrderDetail', \{ orderId: row\.id \}\)/);
    expect(text).toMatch(/navigation\.navigate\('RefillDetail', \{ refillId: row\.id \}\)/);
    const header = jsx(block, 'View').filter((element) => attr(element, 'accessibilityLabel') === 'rowLabel(t, driver, fetchedAt, now)');
    expect(header).toHaveLength(1);
    expect(header[0].getText()).toMatch(/\baccessible\b/);
  });
});

describe('ORD-025 wiring: Home\'s row and its polling, S23\'s polling and states, the key, the call, the route', () => {
  const home = parse('screens/distributor/HomeScreen.tsx');
  const homeText = read('screens/distributor/HomeScreen.tsx');

  it('ORD-025 Home\'s row sits after the problems row and before Receive, only while someone is listed, and opens S23', () => {
    const rows = jsx(home, 'StatusRow');
    const at = (key: string) => {
      const found = rows.filter((row) => attr(row, 'title')?.includes(`'${key}'`));
      expect({ key, rows: found.length }).toEqual({ key, rows: 1 });
      return found[0];
    };
    const problems = at('home.problems');
    const drivers = at('home.drivers.title');
    const receive = at('home.tiles.receive');
    expect(problems.getStart()).toBeLessThan(drivers.getStart());
    expect(drivers.getStart()).toBeLessThan(receive.getStart());
    expect(conditionsAround(drivers)).toEqual(['driversLine']);
    expect(constValue(home, 'driversLine').getText()).toBe('homeDriversLine(t, drivers.data?.drivers ?? [])');
    expect(attr(drivers, 'onPress')).toBe("() => navigation.navigate('Drivers')");
    expect(attr(drivers, 'icon')).toBe('truck');
    expect(drivers.getText()).toMatch(/\bsubtitleStrong\b/);
    expect(attr(drivers, 'testID')).toBe('home.drivers');
  });

  it('ORD-025 Home polls every 30 s while in front, only while an order is active, a van is coming back or someone is listed', () => {
    const options = queryOptions(home, 'shopKeys.drivers');
    expect(option(options, 'queryFn')?.getText()).toBe('fetchShopDrivers');
    expect(constValue(home, 'driversPoll').getText()).toBe('useFocusedInterval(POLL_MS.ordersList)');
    expect(constValue(home, 'vansComing').getText()).toBe('scanFlowOn ? incoming.data?.vans.length ?? 0 : 0');
    // The interval itself, run with the screen's values: 30 s or nothing.
    const interval = option(options, 'refetchInterval')?.getText() ?? '';
    const run = new Function('activeCount', 'vansComing', 'driversPoll', `return (${interval});`) as (
      activeCount: number,
      vansComing: number,
      driversPoll: number | false,
    ) => (query: { state: { data?: DistributorDriversDto } }) => number | false;
    const none = { state: {} };
    const listed = { state: { data: view(KASHIF) } };
    const empty = { state: { data: view() } };
    expect(run(0, 0, 30_000)(none)).toBe(false);
    expect(run(0, 0, 30_000)(empty)).toBe(false);
    expect(run(1, 0, 30_000)(none)).toBe(30_000);
    expect(run(0, 2, 30_000)(empty)).toBe(30_000);
    expect(run(0, 0, 30_000)(listed)).toBe(30_000);
    // Off screen or in the background: never.
    expect(run(1, 2, false)(listed)).toBe(false);
  });

  it('ORD-025 pull-to-refresh and the return to Home ask again (refetchAll)', () => {
    expect(constValue(home, 'refetchDrivers').getText()).toBe('drivers.refetch');
    const all = constValue(home, 'refetchAll').getText();
    expect(all).toMatch(/\n\s+refetchDrivers\(\),\n/);
    expect(homeText).toMatch(/usePullRefresh\(refetchAll\)/);
    expect(homeText).toMatch(/useRefetchOnReturn\(refetchAll\)/);
  });

  it('ORD-025 S23 asks on open and every 20 s while in front, runs a clock, and holds its own list under a fixed map', () => {
    const screen = parse('screens/distributor/drivers/DriversScreen.tsx');
    const options = queryOptions(screen, 'shopKeys.drivers');
    expect(option(options, 'queryFn')?.getText()).toBe('fetchShopDrivers');
    expect(option(options, 'refetchInterval')?.getText()).toBe('poll');
    // [launch review] It shares Home's key, and the app counts an answer as fresh for 30 s: without this it would open
    // on Home's answer and ask only at the first poll, 20 s later.
    expect(option(options, 'refetchOnMount')?.getText()).toBe("'always'");
    expect(constValue(screen, 'poll').getText()).toBe('useFocusedInterval(POLL_MS.orderOnTheWay)');
    expect(constValue(screen, 'now').getText()).toBe('useNow(CLOCK_MS)');
    expect(constValue(screen, 'CLOCK_MS').getText()).toBe('15_000');
    const frame = jsx(screen, 'Screen');
    expect(frame).toHaveLength(1);
    expect(attr(frame[0], 'scroll')).toBe('false');
    expect(attr(frame[0], 'padded')).toBe('false');
    expect(jsx(screen, 'ScrollView')).toEqual([]);
    const [list] = jsx(screen, 'FlatList');
    expect(attr(list, 'refreshControl')).toMatch(/^<RefreshControl refreshing=\{pull\.refreshing\} onRefresh=\{pull\.onRefresh\}/);
    expect(attr(list, 'extraData')).toBe('`${now}|${fetchedAt}`');
    // The map sits before the list, outside it.
    const [map] = jsx(screen, 'DriversMap');
    expect(map.getStart()).toBeLessThan(list.getStart());
    expect(attr(list, 'ListHeaderComponent')).not.toMatch(/DriversMap/);
    // States: saved data whose refresh failed, the first load, and nobody listed.
    expect(attr(list, 'ListHeaderComponent')).toMatch(/drivers\.isError && view \?[\s\S]*<StaleNotice updatedAt=\{drivers\.dataUpdatedAt\}/);
    expect(attr(list, 'ListEmptyComponent')).toMatch(/<FirstLoadState[\s\S]*skeleton=\{<SkeletonList rows=\{2\} \/>\}/);
    expect(attr(list, 'ListEmptyComponent')).toMatch(/<EmptyState icon="truck" title=\{t\('home\.drivers\.empty'\)\} \/>/);
    expect(jsx(screen, 'Button').map((button) => attr(button, 'label'))).toEqual(["t('home.drivers.showAll')"]);
  });

  it('ORD-025 the clock ticks only while the screen is in front and the app active', () => {
    const now = read('hooks/useNow.ts');
    expect(now).toMatch(/const interval = useFocusedInterval\(ms\);/);
    expect(now).toMatch(/if \(interval === false\) return;/);
    expect(now).toMatch(/return \(\) => clearInterval\(timer\);/);
  });

  it('ORD-025 one key under home for both, the call, and the route', () => {
    expect(shopKeys.drivers).toEqual(['home', 'drivers']);
    expect(read('screens/distributor/shared/keys.ts')).toMatch(/drivers: \[\.\.\.qk\.home, 'drivers'\] as const,/);
    expect(read('screens/distributor/shared/api.ts')).toMatch(/api\.get<DistributorDriversDto>\('\/distributor\/drivers'\)/);
    const stack = parse('navigation/DistributorStack.tsx');
    expect(read('navigation/DistributorStack.tsx')).toMatch(/\n  Drivers: undefined;\n/);
    const screens = jsx(stack, 'Stack.Screen').filter((s) => attr(s, 'name') === 'Drivers');
    expect(screens).toHaveLength(1);
    expect(attr(screens[0], 'component')).toBe('DriversScreen');
    expect(attr(screens[0], 'options')).toBe("{ title: t('home.drivers.title') }");
  });
});

describe('UXQ-038 "Your drivers" passes the Definition of simple: plain words within the budgets', () => {
  /** Every string under a node of the English resources. */
  function strings(node: unknown, prefix: string): [string, string][] {
    if (typeof node === 'string') return [[prefix, node]];
    if (!node || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, value]) => strings(value, prefix ? `${prefix}.${key}` : key));
  }
  const COPY = strings(en.home.drivers, 'home.drivers');

  it('UXQ-038 no banned word (UX_PRINCIPLES §5.3), no new phrase, no raw code, no brackets on the phone', () => {
    expect(COPY.length).toBeGreaterThanOrEqual(20);
    const banned = /\b(ledger|reconcil\w*|idempoten\w*|client|admin|fee|charged|debit|credit\w*|on hold|pending|mismatch|holder|custody|case|module|pilot|engineering|legacy|OTP|submit|OK|invalid|error|No internet|job|run|skipped|hand over|hand back|trip|on the road|track\w*|GPS)\b/i;
    for (const [key, text] of COPY) {
      expect([key, banned.test(text)]).toEqual([key, false]);
      expect([key, /[()[\];]/.test(text)]).toEqual([key, false]);
      expect([key, /\b[A-Z]+_[A-Z_]+\b/.test(text)]).toEqual([key, false]);
    }
  });

  it('UXQ-038 [owner, 2026-12-12] a driver is listed from the assignment: only the on-the-way line says "on the way", and no line says they carry or left with anything', () => {
    for (const [key, text] of COPY) {
      expect([key, /on the way/i.test(text)]).toEqual([key, key === 'home.drivers.order']);
      expect([key, /\b(carr\w*|left|loaded|leav\w*)\b/i.test(text)]).toEqual([key, false]);
    }
    // The on-the-way line is read only at ON_THE_WAY; every other stage takes the stage line.
    const order = KASHIF.orders[0];
    for (const stage of ['DRIVER_ASSIGNED', 'LOADING'] as const) expect(model.orderLine(t, { ...order, stage })).not.toMatch(/on the way/i);
  });

  it('UXQ-038 the title and "Show all" at most 3 words, the empty line at most 8, every line\'s fixed words at most 8', () => {
    const copy = en.home.drivers;
    expect(words(copy.title)).toBeLessThanOrEqual(3);
    expect(words(copy.showAll)).toBeLessThanOrEqual(3);
    expect(words(copy.empty)).toBeLessThanOrEqual(8);
    for (const [key, text] of COPY) expect([key, words(text) <= 8]).toEqual([key, true]);
  });

  it('UXQ-038 the normal screen (one driver, one order) has at most 25 fixed words, the stage words are the chips\'', () => {
    const copy = en.home.drivers;
    const fixed = [copy.title, copy.updatedNow, copy.order, copy.kmFrom].map(words).reduce((sum, n) => sum + n, 0);
    expect(fixed).toBeLessThanOrEqual(25);
    expect(model.orderLine(t, { ...KASHIF.orders[0], stage: 'LOADING' })).toContain(en.stages.order.LOADING);
    expect(model.refillLine(t, IMRAN.refills[0])).toContain(en.stages.refill.AT_STATION);
    // One line for "no location yet", a phone gone quiet and a location held back: it never says why.
    expect(copy.noLocation).toBe('No location right now');
  });
});
