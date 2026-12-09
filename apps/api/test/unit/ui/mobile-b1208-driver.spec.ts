/**
 * b1208 (owner batch 2026-12-08), the driver app (BUILD_SPEC §5.1, §7.3 U1): the trip's visits in any order, joins
 * while loading and the mid-trip unload (change 1), fewer at the door and Undo as a real read (changes 2, 2b;
 * U-12.3), Customer's OK with its "Send to" and "Someone else" sheets (changes 4, 6, 7; U-21, U-24), the finish
 * line (U-18), and the scan panel's "Type serial" and "Which maker?" (change 8).
 *
 * The phone has no UI test runner: the rules run as plain logic (tripModel.ts, visitModel.ts, visitStore.ts,
 * customerOk/customerOkModel.ts, customerOk/recipientRows.ts), with the English copy, and the screens are read as
 * syntax trees (the API's jest can't load a .tsx file).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { TFunction } from 'i18next';
import type {
  ConfirmationRecipientOption,
  ConfirmationView,
  ConfirmSendDto,
  StopConfirmDto,
  StopProgress,
  VanLeftoverCylinder,
} from '@smartfleet/shared-types';

const MOBILE_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'src');
const DRIVER = path.join(MOBILE_SRC, 'screens', 'driver');
const CUSTOMER_OK = path.join(DRIVER, 'customerOk');

/* eslint-disable @typescript-eslint/no-var-requires */
const trips = require(path.join(DRIVER, 'tripModel.ts')) as typeof import('../../../../mobile/src/screens/driver/tripModel');
const visits = require(path.join(DRIVER, 'visitModel.ts')) as typeof import('../../../../mobile/src/screens/driver/visitModel');
const { useVisitStore } = require(path.join(DRIVER, 'visitStore.ts')) as typeof import('../../../../mobile/src/screens/driver/visitStore');
const ok = require(path.join(CUSTOMER_OK, 'customerOkModel.ts')) as typeof import('../../../../mobile/src/screens/driver/customerOk/customerOkModel');
const recipients = require(path.join(CUSTOMER_OK, 'recipientRows.ts')) as typeof import('../../../../mobile/src/screens/driver/customerOk/recipientRows');
const keys = require(path.join(MOBILE_SRC, 'api', 'keys.ts')) as typeof import('../../../../mobile/src/api/keys');
const { en } = require(path.join(MOBILE_SRC, 'i18n', 'en', 'index.ts')) as typeof import('../../../../mobile/src/i18n/en');
/* eslint-enable @typescript-eslint/no-var-requires */

type TripDetail = import('../../../../mobile/src/screens/driver/tripModel').TripDetail;
type TripStop = import('../../../../mobile/src/screens/driver/tripModel').TripStop;
type DeliveryProgress = import('../../../../mobile/src/screens/driver/tripModel').DeliveryProgress;
type ScanRead = import('../../../../mobile/src/ui/scan').ScanRead;

// ---- The English copy as the app reads it: i18next v3 plurals (`key` for 1, `key_plural` else) ------------------

function lookup(key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), en);
}

function translate(key: string, options: Record<string, unknown> = {}): string {
  const count = options.count;
  let value = typeof count === 'number' && count !== 1 ? lookup(`${key}_plural`) : undefined;
  if (typeof value !== 'string') value = lookup(key);
  if (typeof value !== 'string') throw new Error(`no English for ${key}`);
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => (options[name] === undefined ? `{{${name}}}` : String(options[name])));
}
const t = translate as unknown as TFunction;

// ---- Syntax-tree helpers (as mobile-rev23-driver.spec.ts) --------------------------------------------------------

function parse(relative: string): ts.SourceFile {
  const file = path.join(MOBILE_SRC, relative);
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function read(relative: string): string {
  return fs.readFileSync(path.join(MOBILE_SRC, relative), 'utf8');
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

function attributeValue(element: JsxTag, name: string): ts.Expression | undefined {
  const property = element.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
  const init = property?.initializer;
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init;
  return ts.isJsxExpression(init) ? init.expression : undefined;
}

/** The conditions (`a ? … : …`, `a && …`, `if (a)`) a node sits under, innermost first. */
function guardsOf(node: ts.Node): string[] {
  const out: string[] = [];
  let child: ts.Node = node;
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isConditionalExpression(current) && current.condition !== child) out.push(current.condition.getText());
    if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && current.right === child) {
      out.push(current.left.getText());
    }
    if (ts.isIfStatement(current) && current.thenStatement === child) out.push(current.expression.getText());
    child = current;
    current = current.parent;
  }
  return out;
}

// ---- Fixtures ---------------------------------------------------------------------------------------------------

const SIZE = 'type-118';

function delivery(over: { done?: number; needed?: number; complete?: boolean; expected?: number; taken?: number; items?: DeliveryProgress['give']['items'] } = {}): DeliveryProgress {
  const done = over.done ?? 0;
  const needed = over.needed ?? 3;
  return {
    type: 'DELIVERY',
    give: {
      lines: [{ cylinderTypeId: SIZE, sizeLabel: '11.8 kg', needed, done }],
      doneCount: done,
      neededCount: needed,
      complete: over.complete ?? done >= needed,
      items: over.items ?? [],
    },
    takeBack: {
      expected: over.expected ?? 3,
      count: over.taken ?? 0,
      byState: { EMPTY: over.taken ?? 0, PART_FILLED: 0, FULL: 0 },
      items: [],
      unlabelled: [],
    },
    canFinish: done > 0,
    blockers: done > 0 ? [] : [{ code: 'DELIVERY_NONE_GIVEN', details: { ordered: needed } }],
  };
}

function stop(id: string, seq: number, status: string, progress: StopProgress | null = null, confirm: StopConfirmDto | null = null): TripStop {
  return {
    id,
    seq,
    type: seq === 0 ? 'STORE_PICKUP' : 'DELIVERY',
    stopType: seq === 0 ? 'STORE_PICKUP' : 'DELIVERY',
    status,
    title: id,
    orderId: seq === 0 ? null : `order-${id}`,
    progress,
    confirm,
  } as unknown as TripStop;
}

function trip(stops: TripStop[], over: Partial<TripDetail> = {}): TripDetail {
  return {
    id: 'trip-1',
    status: 'IN_PROGRESS',
    stops,
    orders: stops
      .filter((candidate) => candidate.orderId)
      .map((candidate) => ({ id: candidate.orderId, status: 'IN_TRANSIT', client: { name: candidate.title }, distributor: { code: 'AG' }, lines: [] })),
    van: null,
    allowedActions: [],
    ...over,
  } as unknown as TripDetail;
}

const loadDone = stop('load', 0, 'DONE');

function cylinder(shortCode: string, over: Partial<VanLeftoverCylinder> = {}): VanLeftoverCylinder {
  return { shortCode, sizeLabel: '11.8 kg', state: 'FULL', came: 'NOT_DELIVERED', ...over } as VanLeftoverCylinder;
}

function given(code: string, over: Partial<NonNullable<DeliveryProgress['give']['items']>[number]> = {}) {
  return { code, shortNo: null, shortCode: `ALP ${code}`, makerId: 'maker-alp', sizeLabel: '11.8 kg', cylinderTypeId: SIZE, ...over };
}

function readOf(over: Partial<ScanRead> = {}): ScanRead {
  return { scanId: 'scan-1', code: '240225', entryMethod: 'QR', ...over };
}

// ---- Change 1: the trip, Load and Unload --------------------------------------------------------------------------

describe('DRV-062 DRV-063 Visits in any order, joins while loading, and the unload of what comes back', () => {
  it('DRV-062 the footer goes to the visit in progress, else the first still to do, in trip order', () => {
    const sana = stop('sana', 1, 'PENDING', delivery());
    const usman = stop('usman', 2, 'ARRIVED', delivery({ done: 1, needed: 1 }));
    const ali = stop('ali', 3, 'PENDING', delivery());
    // Usman's visit was begun first (any order): the footer goes back to it, not to Sana by seq.
    expect(trips.nextStep(trip([loadDone, sana, usman, ali]))).toEqual({ kind: 'DELIVER', stop: usman });
    expect(trips.stopStepState(trip([loadDone, sana, usman, ali]), usman)).toBe('IN_PROGRESS');
    // None begun: the first still to do; a done one is skipped.
    const sanaDone = stop('sana', 1, 'DONE', delivery({ done: 3 }));
    expect(trips.nextStep(trip([loadDone, sanaDone, stop('usman', 2, 'PENDING', delivery()), ali]))).toMatchObject({ kind: 'DELIVER', stop: { id: 'usman' } });
    // The load still comes first, and the old rules stay (planned, closed).
    expect(trips.nextStep(trip([stop('load', 0, 'ARRIVED'), usman]))).toMatchObject({ kind: 'LOAD' });
    expect(trips.nextStep(trip([loadDone, usman], { status: 'PLANNED' }))).toEqual({ kind: 'START' });
  });

  it('DRV-062 (REV mobile-ux-05) the trip\'s delivery row keeps its chips under the title: the step chip, and the answer chip once done', () => {
    const row = parse('screens/driver/DeliverRow.tsx');
    const rows = jsx(row, 'ListRow');
    expect(rows).toHaveLength(1);
    expect(rows[0].attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === 'trailing')).toBe(false);
    const below = attributeValue(rows[0], 'below')?.getText() ?? '';
    expect(below).toMatch(/<StatusChip kind="step"/);
    expect(below).toMatch(/\{answer \? <StatusChip kind="answer" value=\{answer\}/);
    expect(row.getFullText()).toMatch(/const answer = stop\.status === 'DONE' \? answerChipOf\(stop\.confirm\) : null;/);
    // The Trip screen renders every visit with it.
    const tripScreen = parse('screens/driver/TripScreen.tsx');
    expect(jsx(tripScreen, 'DeliverRow')).toHaveLength(1);
    // The answer chip: deriveAnswerChip, none before the finish or for a cancelled link.
    const confirm = (over: Partial<StopConfirmDto>): StopConfirmDto => ({ status: 'PENDING', response: null, noAnswer: false, caseOpen: false, sendsUsed: 0, sendsLimit: 5, ...over });
    expect(trips.answerChipOf(null)).toBeNull();
    expect(trips.answerChipOf(confirm({}))).toBe('PENDING');
    expect(trips.answerChipOf(confirm({ status: 'ANSWERED', response: 'NO' }))).toBe('NO');
    expect(trips.answerChipOf(confirm({ noAnswer: true, caseOpen: true }))).toBe('UNCONFIRMED');
    expect(trips.answerChipOf(confirm({ status: 'CANCELLED' }))).toBeNull();
  });

  it('DRV-063 comingBackOf leaves out the fulls still out for delivery; keepForCustomersOf counts them (DRV-064 "Keep 2 full")', () => {
    const van = {
      full: 3,
      empty: 1,
      partFilled: 0,
      total: 4,
      cylinders: [
        cylinder('AG-C0001', { outForDelivery: true }),
        cylinder('AG-C0002', { outForDelivery: true }),
        cylinder('AG-C0003'),
        cylinder('AG-C0011', { state: 'EMPTY', came: 'TAKEN_BACK', outForDelivery: false }),
      ],
    };
    const midTrip = trip([loadDone, stop('sana', 1, 'DONE'), stop('usman', 2, 'PENDING')], { van });
    expect(trips.comingBackOf(midTrip)?.map((c) => c.shortCode)).toEqual(['AG-C0003', 'AG-C0011']);
    expect(trips.keepForCustomersOf(midTrip)).toBe(2);
    expect(translate('driver.unload.keep', { count: 2 })).toBe('Keep 2 full for your customers.');
    expect(translate('driver.trip.toUnload', { count: 2 })).toBe('2 to unload');
    // An older server sends no `outForDelivery`: read as false (everything comes back); no list: null (the counts).
    const older = trip([loadDone], { van: { full: 1, empty: 0, partFilled: 0, total: 1, cylinders: [cylinder('AG-C0003')] } });
    expect(trips.comingBackOf(older)).toHaveLength(1);
    expect(trips.comingBackOf(trip([loadDone], { van: { full: 1, empty: 0, partFilled: 0, total: 1 } }))).toBeNull();
    expect(trips.keepForCustomersOf(trip([loadDone]))).toBe(0);
    // The Unload row counts what comes back; Unload mid-trip lists only it, with no count and "Back to trip".
    const tripScreen = read('screens/driver/TripScreen.tsx');
    expect(tripScreen).toMatch(/const toUnload = comingBackOf\(trip\)\?\.length \?\? onVan;/);
    expect(tripScreen).toMatch(/t\('driver\.trip\.toUnload', \{ count: toUnload \}\)/);
    expect(tripScreen).not.toMatch(/driver\.trip\.onVan/);
    expect(lookup('driver.trip.onVan')).toBeUndefined();
    const unload = parse('screens/driver/UnloadScreen.tsx');
    const keep = jsx(unload, 'NoticeStrip').find((strip) => attributeValue(strip, 'testID')?.getText() === '"unload.keep"');
    expect(keep).toBeDefined();
    expect(guardsOf(keep!)).toEqual(expect.arrayContaining(['keep > 0', 'hasOpenStop(view) && back']));
    expect(unload.getFullText()).toMatch(/t\('driver\.unload\.nothingNow'\)/);
    // Mid-trip the hint shows only while nothing stays for a customer (§5.1: at most 14 words; beside "Keep 2 full…"
    // "Give each cylinder…" would read as the opposite). The trip-end screen keeps it.
    const hints = jsx(unload, 'Text').filter((text) => attributeValue(text, 'testID')?.getText() === '"unload.hint"');
    expect(hints).toHaveLength(2);
    expect(guardsOf(hints[0])).toEqual(expect.arrayContaining(['hint', 'hasOpenStop(view) && back']));
    expect(unload.getFullText()).toMatch(/const hint = back\.length > 0 && keep === 0;/);
    expect(guardsOf(hints[1])).not.toContain('hint');
  });

  it('DRV-063 addedVisitIds names the visits that joined after the first render (DRV-061 "Usman added to this trip")', () => {
    const first = trip([stop('load', 0, 'ARRIVED'), stop('sana', 1, 'PENDING')]);
    const seen = new Set(trips.deliveryStops(first).map((candidate) => candidate.id));
    expect(trips.addedVisitIds(seen, first)).toEqual([]);
    const later = trip([stop('load', 0, 'ARRIVED'), stop('sana', 1, 'PENDING'), stop('usman', 2, 'PENDING'), stop('gone', 3, 'CANCELLED')]);
    expect(trips.addedVisitIds(seen, later)).toEqual(['usman']);
    expect(translate('driver.load.added', { count: 1, name: 'Usman' })).toBe('Usman added to this trip');
    expect(translate('driver.load.added', { count: 2, name: 'Usman' })).toBe('2 customers added to this trip');
    expect(translate('driver.load.noCustomers')).toBe('No customers left on this trip.');
    // Load keeps the first render's visits, refreshes on LOAD_INCOMPLETE and shows the strip above the title.
    const load = read('screens/driver/LoadScreen.tsx');
    expect(load).toMatch(/if \(data && firstSeen\.current === null\) firstSeen\.current = new Set\(deliveryStops\(data\)/);
    expect(load).toMatch(/if \(error\.code === 'LOAD_INCOMPLETE'\) void refreshTrip\(queryClient, tripId\);/);
    expect(load).toMatch(/testID="load\.added"/);
  });
});

// ---- Changes 2 and 2b: fewer at the door, Undo -----------------------------------------------------------------------

describe('DRV-071 Visit screen: deliver fewer, say why, see "Delivered 2 of 3"', () => {
  it('DRV-071 phases and pins: Take back is pinned only while one is given; Edit pins Deliver even when all are given', () => {
    const short = stop('sana', 1, 'ARRIVED', delivery({ done: 2 }));
    const full = stop('sana', 1, 'ARRIVED', delivery({ done: 3 }));
    const none = stop('sana', 1, 'ARRIVED', delivery({ done: 0 }));
    expect(visits.visitPhase(trip([loadDone, short]), short, null)).toBe('DELIVER');
    expect(visits.visitPhase(trip([loadDone, short]), short, 'TAKE_BACK')).toBe('TAKE_BACK');
    expect(visits.visitPhase(trip([loadDone, full]), full, null)).toBe('TAKE_BACK');
    expect(visits.visitPhase(trip([loadDone, full]), full, 'DELIVER')).toBe('DELIVER');
    // An undo that leaves none given drops the pin: Deliver, with "Could not deliver" back.
    expect(visits.visitPhase(trip([loadDone, none]), none, 'TAKE_BACK')).toBe('DELIVER');
    expect(visits.pinLapsed(delivery({ done: 0 }), 'TAKE_BACK')).toBe(true);
    expect(visits.pinLapsed(delivery({ done: 1 }), 'TAKE_BACK')).toBe(false);
    // A pin never changes the other phases.
    const done = stop('sana', 1, 'DONE', delivery({ done: 2 }));
    expect(visits.visitPhase(trip([loadDone, done]), done, 'DELIVER')).toBe('DONE');
    const driving = stop('sana', 1, 'PENDING', delivery());
    expect(visits.visitPhase(trip([loadDone, driving]), driving, 'TAKE_BACK')).toBe('DRIVE');
  });

  it('DRV-071 "Done delivering" is off at 0 given with "3 more to deliver", on from 1; short asks why', () => {
    expect(visits.doneDeliveringState(delivery({ done: 0 }))).toEqual({ enabled: false, left: 3, short: false });
    expect(visits.doneDeliveringState(delivery({ done: 2 }))).toEqual({ enabled: true, left: 1, short: true });
    expect(visits.doneDeliveringState(delivery({ done: 3 }))).toEqual({ enabled: true, left: 0, short: false });
    expect(translate('driver.visit.left', { count: 3 })).toBe('3 more to deliver');
    expect(translate('driver.visit.giveShort.title', { given: 2, ordered: 3 })).toBe('Delivered 2 of 3');
    expect(en.driver.visit.giveShort.reason).toEqual({ CUSTOMER_DID_NOT_NEED: "Customer didn't need them", OTHER: 'Other' });
    expect(translate('driver.visit.deliveredOf', { given: 2, ordered: 3 })).toBe('Delivered 2 of 3');
    expect(en.driver.visit.lockedUndo).toBe('Undo the delivered ones to use this.');
  });

  it('DRV-071 "Finish visit" asks the give question first, then the take-back one, and sends only what applies', () => {
    const held = { reasonCode: 'CUSTOMER_DID_NOT_NEED' as const };
    // 2 of 3 given, 1 of 2 taken back (the effective expected comes from the server).
    const visit = delivery({ done: 2, expected: 2, taken: 1 });
    expect(visits.finishQuestions(visit, null)).toEqual(['GIVE', 'TAKE_BACK']);
    expect(visits.finishQuestions(visit, held)).toEqual(['TAKE_BACK']);
    expect(visits.finishQuestions(delivery({ done: 2, expected: 2, taken: 2 }), held)).toEqual([]);
    // A full give never asks why, and nothing given is the server's DELIVERY_NONE_GIVEN, not a question.
    expect(visits.finishQuestions(delivery({ done: 3, expected: 3, taken: 3 }), null)).toEqual([]);
    expect(visits.finishQuestions(delivery({ done: 0, expected: 3, taken: 3 }), null)).toEqual([]);
    expect(visits.finishBody(visit, held, { reasonCode: 'CUSTOMER_KEPT' })).toEqual({ giveShort: held, takeBackShort: { reasonCode: 'CUSTOMER_KEPT' } });
    // A held reason goes only while the give is short.
    expect(visits.finishBody(delivery({ done: 3 }), held, null)).toEqual({});
    // The server counted differently (visit §2.6): GIVE_SHORT reads the trip again, then asks why with its numbers;
    // DELIVERY_NONE_GIVEN reads the trip again (back to Deliver). The take-back sheet's finish too: its answer waits
    // for the give question and then goes with it.
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(
      /void refreshTrip\(queryClient, tripId\)\.finally\(\(\) => \{\s*swapTimer\.current = setTimeout\(\(\) => openGiveSheet\('FINISH', counts\), SHEET_SWAP_MS\);/,
    );
    expect(screen).toMatch(/\} else if \(error\.code === 'GIVE_SHORT'\) \{\s*askGiveAgain\(error\.details\);/);
    expect(screen).toMatch(/if \(partial && error\.code === 'GIVE_SHORT'\) \{\s*pendingTakeBack\.current = takeBackShort;\s*askGiveAgain\(error\.details\);/);
    expect(screen).toMatch(/if \(partial && error\.code === 'DELIVERY_NONE_GIVEN'\) \{\s*void refreshTrip\(queryClient, tripId\);/);
    expect(screen).toMatch(/if \(takeBack\) \{\s*visitDone\.mutate\(finishBody\(current, reason, takeBack\)\);/);
  });

  it('DRV-071 the reason is held on the phone per visit, and forgotten when the visit is done', () => {
    const store = useVisitStore.getState();
    store.hold('stop-1', { reasonCode: 'OTHER', note: 'Gate locked' });
    store.setPin('stop-1', 'TAKE_BACK');
    expect(useVisitStore.getState().byStop['stop-1']).toEqual({ pin: 'TAKE_BACK', giveShort: { reasonCode: 'OTHER', note: 'Gate locked' } });
    store.clear('stop-1');
    expect(useVisitStore.getState().byStop['stop-1']).toBeUndefined();
    // The screen clears it once the visit is DONE, drops a lapsed pin and a reason a full give made moot.
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(/if \(stopStatus === 'DONE'\) \{\s*store\.clear\(stopId\);/);
    expect(screen).toMatch(/if \(pinLapsed\(visitRef\.current, now\.pin\)\) store\.setPin\(stopId, null\);/);
    expect(screen).toMatch(/if \(giveComplete && now\.giveShort\) store\.hold\(stopId, null\);/);
  });

  it('DRV-071 DRV-072 Undo, Edit and "Done delivering" show only while features.partialDelivery (an older server: the visit as before)', () => {
    const source = parse('screens/driver/VisitScreen.tsx');
    const text = source.getFullText();
    expect(text).toMatch(/const partial = config\.features\.partialDelivery;/);
    expect(text).toMatch(/const pin = partial \? memory\.pin : null;/);
    // The Delivered list (each row's Undo) and the Cancel of undo mode.
    const list = jsx(source, 'DeliveredList');
    expect(list).toHaveLength(1);
    expect(guardsOf(list[0])).toContain('partial && visit');
    const cancel = jsx(source, 'Button').filter((button) => attributeValue(button, 'label')?.getText() === "t('driver.visit.undoCancel')");
    expect(cancel).toHaveLength(1);
    expect(guardsOf(cancel[0])).toContain('partial && readMode');
    // "Done delivering" replaces the disabled "Finish visit" only with the flag.
    const doneDelivering = jsx(source, 'Button').filter((button) => attributeValue(button, 'label')?.getText() === "t('driver.visit.doneDelivering')");
    expect(doneDelivering).toHaveLength(1);
    expect(guardsOf(doneDelivering[0])).toContain('partial && visit');
    // Edit on the take-back notice, and the R14 strip's Undo.
    const notices = jsx(source, 'NoticeStrip').filter((strip) => attributeValue(strip, 'testID')?.getText() === '"visit.delivered"');
    expect(notices).toHaveLength(2);
    for (const notice of notices) expect(attributeValue(notice, 'action')?.getText()).toMatch(/^partial \? \{ label: t\('driver\.visit\.edit'\)/);
    expect(text).toMatch(/if \(!partial \|\| refusal\.code !== 'SCAN_GIVEN_THIS_VISIT'\) return null;/);
    const handover = jsx(source, 'ScanPanel').filter((panel) => attributeValue(panel, 'step')?.getText() === '"HANDOVER"');
    expect(handover).toHaveLength(1);
    expect(attributeValue(handover[0], 'readMode')?.getText()).toBe('partial ? readMode : null');
    // "Could not deliver": the old line without Undo, the new one with it.
    expect(text).toMatch(/lockedText=\{partial \? t\('driver\.visit\.lockedUndo'\) : t\('driver\.visit\.locked'\)\}/);
  });
});

describe('DRV-072 Visit screen: Undo from the Delivered list (scan the cylinder to confirm), Edit, and Undo on the take-back refusal', () => {
  const row = given('240225');

  it('DRV-072 a row\'s Undo enters undo mode for that row; Cancel leaves it; nothing is sent by the tap', () => {
    let mode = visits.undoModeReducer(null, { type: 'enter', item: row, label: 'ALP 240225' });
    expect(mode).toEqual({ item: row, label: 'ALP 240225' });
    expect(translate('driver.visit.undoScan', { shortCode: mode!.label })).toBe('Scan ALP 240225 to put it back on the van.');
    expect(en.driver.visit.undoCancel).toBe('Cancel');
    mode = visits.undoModeReducer(mode, { type: 'cancel' });
    expect(mode).toBeNull();
    // Leaving the Deliver step ends it too.
    expect(visits.undoModeReducer({ item: row, label: 'x' }, { type: 'leave' })).toBeNull();
    // The tap itself only enters the mode: the screen dispatches, it never posts.
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(/onUndo=\{\(item, label\) => dispatchUndo\(\{ type: 'enter', item, label \}\)\}/);
    expect(screen).toMatch(/onPress=\{\(\) => onUndo\(item, label\)\}/);
    expect(screen).not.toMatch(/confirm\(/);
  });

  it('DRV-072 the next read is sent as UNDO_HANDOVER with the read\'s own code and entry method, and the row\'s maker only when it names that row', () => {
    // The camera read the row's serial: the row's maker goes with it (no "Which maker?").
    const camera = visits.undoRead(readOf({ intent: visits.UNDO_INTENT }), row);
    expect(trips.tripScanBody('stop-1', 'UNDO_HANDOVER', camera)).toEqual({
      scanId: 'scan-1',
      stopId: 'stop-1',
      action: 'UNDO_HANDOVER',
      code: '240225',
      entryMethod: 'QR',
      makerId: 'maker-alp',
    });
    // Typed by its label or with the stamp word: still that row, still a typed read.
    expect(visits.undoRead(readOf({ code: 'alp-240225', entryMethod: 'TYPED' }), row)).toEqual({ scanId: 'scan-1', code: 'alp-240225', entryMethod: 'TYPED', makerId: 'maker-alp' });
    expect(visits.undoRead(readOf({ code: 'S.NO 240225' }), row).makerId).toBe('maker-alp');
    // Another cylinder in his hand: its own read, no maker of the row (the server undoes the one the read names).
    expect(visits.undoRead(readOf({ code: '240226' }), row)).toEqual({ scanId: 'scan-1', code: '240226', entryMethod: 'QR' });
    // A maker picked on "Which maker?" wins; an old label has no maker to add.
    expect(visits.undoRead(readOf({ makerId: 'maker-bet' }), row).makerId).toBe('maker-bet');
    expect(visits.undoRead(readOf({ code: 'AG-C0042-QR' }), given('AG-C0042-QR', { shortCode: 'AG-C0042', makerId: null })).makerId).toBeUndefined();
    // No take-back state and no intent travel with an undo.
    expect(visits.undoRead(readOf({ returnState: 'FULL', intent: visits.UNDO_INTENT }), null)).toEqual({ scanId: 'scan-1', code: '240225', entryMethod: 'QR' });
    expect(visits.readNamesItem('ALP240225', row)).toBe(true);
    expect(visits.readNamesItem('BET 240225', row)).toBe(false);
  });

  it('DRV-072 a recorded undo ends the mode ("ALP 240225 back on the van"); a refusal keeps it until Cancel', () => {
    const mode = { item: row, label: 'ALP 240225' };
    expect(visits.undoModeReducer(mode, { type: 'refused' })).toBe(mode);
    expect(visits.undoModeReducer(mode, { type: 'answered' })).toBeNull();
    expect(translate('driver.visit.undone', { shortCode: 'ALP 240225' })).toBe('ALP 240225 back on the van');
    // The screen: a read made in undo mode carries the intent, goes through undoHandover, and ends or keeps the mode.
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(/if \(read\.intent !== UNDO_INTENT\) return scanWith\('HANDOVER'\)\(read\);/);
    expect(screen).toMatch(/await undoHandover\(tripId, stopId, undoRead\(read, item\)\)/);
    expect(screen).toMatch(/dispatchUndo\(\{ type: 'answered' \}\);\s*toast\.show\(\{ message: t\('driver\.visit\.undone'/);
    expect(screen).toMatch(/dispatchUndo\(\{ type: 'refused' \}\);\s*throw thrown;/);
    expect(read('screens/driver/tripApi.ts')).toMatch(/return postTripScan\(tripId, stopId, 'UNDO_HANDOVER', read\);/);
  });

  it('DRV-072 Edit pins Deliver; the R14 strip\'s Undo re-sends that very read as the undo and keeps Take back', () => {
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(/onEdit=\{\(\) => useVisitStore\.getState\(\)\.setPin\(stopId, 'DELIVER'\)\}/);
    expect(screen).toMatch(/useVisitStore\.getState\(\)\.setPin\(stopId, 'TAKE_BACK'\);\s*const item = givenItems\(visitRef\.current\)\.find\(\(candidate\) => readNamesItem\(refusal\.read\.code, candidate\)\) \?\? null;\s*return \(await sendUndo\(\{ \.\.\.refusal\.read, scanId: newRequestId\(\) \}, item\)\)\.reply;/);
    const takeBack = jsx(parse('screens/driver/VisitScreen.tsx'), 'ScanPanel').filter((panel) => attributeValue(panel, 'step')?.getText() === '"TAKE_BACK"');
    expect(attributeValue(takeBack[0], 'refusalAction')?.getText()).toBe('takeBackRefusalAction');
    expect(en.errors.SCAN_GIVEN_THIS_VISIT).toBe('You just delivered this one. Given by mistake? Tap Undo.');
    // The panel puts the action where "Call office" sits, and its answer replaces the refusal in the strip.
    const panel = read('ui/scan/ScanPanel.tsx');
    expect(panel).toMatch(/action = refusalAction \? refusalAction\(\{ code: last\.code, read: readOf\(last\.scan\), error: last\.error \}\) : null;/);
    expect(panel).toMatch(/\{kind === 'refused' && action \? \(\s*<Button\s*label=\{action\.label\}/);
  });

  it('DRV-072 take-back rows show the server\'s label, keyed by it (two makers may share a serial)', () => {
    expect(visits.cylinderLabel({ code: '240225', shortNo: null, shortCode: 'FAS 240225' }, 'AG')).toBe('FAS 240225');
    expect(visits.cylinderLabel({ code: 'AG-C0042-QR', shortNo: 42 }, 'AG')).toBe('AG-C0042');
    expect(visits.cylinderKey({ code: '240225', shortCode: 'FAS 240225' })).toBe('FAS 240225');
    expect(visits.cylinderKey({ code: 'AG-C0042-QR' })).toBe('AG-C0042-QR');
    expect(read('screens/driver/VisitScreen.tsx')).toMatch(/<View key=\{cylinderKey\(item\)\} style=\{styles\.itemRow\} accessible>/);
  });
});

// ---- Changes 4, 6, 7: Customer's OK --------------------------------------------------------------------------------

function option(over: Partial<ConfirmationRecipientOption> & Pick<ConfirmationRecipientOption, 'key' | 'kind'>): ConfirmationRecipientOption {
  return {
    contactId: null,
    name: null,
    phoneE164: '+923001234567',
    phoneDisplay: '0300 1234567',
    blocked: null,
    smsOk: true,
    lastAnswer: null,
    sent: null,
    ...over,
  };
}

const MAIN = option({ key: 'MAIN', kind: 'MAIN', name: 'Sana' });
const SECOND = option({ key: 'SECOND', kind: 'SECOND', phoneE164: '+923211234567', phoneDisplay: '0321 1234567', smsOk: false });
const ALI = option({ key: 'contact-ali', kind: 'OTHER', contactId: 'contact-ali', name: 'Ali', phoneE164: '+923012345678', phoneDisplay: '0301 2345678', lastAnswer: 'YES' });

function send(over: Partial<ConfirmSendDto> = {}): ConfirmSendDto {
  return {
    at: '2026-12-09T11:12:00.000Z',
    channel: 'WHATSAPP',
    state: 'SENT',
    reason: null,
    by: { role: 'DRIVER', name: 'Kashif' },
    to: { kind: 'MAIN', name: 'Sana', phoneDisplay: '0300 1234567' },
    oldLink: false,
    ...over,
  };
}

function view(over: Partial<ConfirmationView> = {}): ConfirmationView {
  return {
    orderId: 'order-1',
    orderShortCode: 'AG-0142',
    status: 'PENDING',
    response: null,
    comment: null,
    respondedAt: null,
    expiresAt: '2026-12-12T11:00:00.000Z',
    reach: 'NOT_SENT',
    lastMessage: null,
    customer: { name: 'Sana', phoneDisplay: '0300 1234567', phoneValid: true },
    delivered: [],
    takenBack: [],
    caseOpen: false,
    allowedActions: ['SEND', 'NO_ANSWER'],
    driverSends: { used: 0, limit: 5 },
    noAnswer: null,
    lastSend: null,
    sends: null,
    recipientOptions: [MAIN, SECOND, ALI],
    defaultRecipientKey: 'MAIN',
    answeredBy: null,
    replies: null,
    ...over,
  };
}

describe('MSG-040 Driver app: "Ask Sana to confirm": send on WhatsApp or by text, "2 of 5 sent", no sends left', () => {
  it('MSG-040 NOT_SENT: "Send on WhatsApp" to the chosen number, "Text message" only when a text can reach it', () => {
    const model = ok.okModel(view(), MAIN, 'Sana', t);
    expect(model).toMatchObject({ phase: 'NOT_SENT', strip: null, warning: null, recipientRow: true, textButton: true, countLine: null, noSends: false, finishWithoutAnswer: true, footer: 'SEND' });
    // The second number can't get a text now (smsOk false): no Text button.
    expect(ok.okModel(view(), SECOND, 'Sana', t).textButton).toBe(false);
    expect(translate('driver.ok.title', { name: 'Sana' })).toBe('Ask Sana to confirm');
    expect(en.driver.ok.btn).toMatchObject({ whatsapp: 'Send on WhatsApp', whatsappShort: 'WhatsApp', sms: 'Text message' });
  });

  it('MSG-040 nobody usable chosen: "Send on WhatsApp" opens the picker (no dead button)', () => {
    const badMain = option({ key: 'MAIN', kind: 'MAIN', name: 'Sana', phoneE164: null, blocked: 'INVALID_NUMBER', smsOk: false });
    const chosen = recipients.chosenRecipient([badMain], null, null);
    expect(chosen).toBeNull();
    const model = ok.okModel(view({ recipientOptions: [badMain], defaultRecipientKey: null }), chosen, 'Sana', t);
    expect(model.footer).toBe('PICK');
    expect(model.textButton).toBe(false);
    expect(recipients.recipientLine(null, 'Sana', t)).toEqual({ title: 'Pick a number', subtitle: null });
    // The screen opens "Send to" when the send has no usable recipient.
    expect(read('screens/driver/customerOk/CustomerOkScreen.tsx')).toMatch(/if \(!recipient\) \{\s*setSheet\('sendTo'\);\s*return;\s*\}/);
  });

  it('MSG-040 WAITING: "Waiting for Sana · Sent on WhatsApp · 4:12 pm", send again side by side, "1 of 5 sent"', () => {
    const model = ok.okModel(view({ lastSend: send(), driverSends: { used: 1, limit: 5 } }), MAIN, 'Sana', t);
    expect(model.phase).toBe('WAITING');
    expect(model.strip).toEqual({ tone: 'warning', icon: 'checking', answer: null, message: 'Waiting for Sana', detail: 'Sent on WhatsApp · 4:12 pm' });
    expect(model).toMatchObject({ whatsappAgain: true, textButton: true, countLine: '1 of 5 sent', footer: 'NEXT' });
    // To another person: waiting for them; a text being sent; the office's send.
    expect(ok.okModel(view({ lastSend: send({ to: { kind: 'OTHER', name: 'Ali', phoneDisplay: '0301 2345678' } }) }), ALI, 'Sana', t).strip?.message).toBe('Waiting for Ali');
    expect(ok.sentLine(send({ channel: 'SMS', state: 'SENDING' }), t)).toBe('Sending text…');
    expect(ok.sentLine(send({ channel: 'SMS' }), t)).toBe('Text sent · 4:12 pm');
    expect(ok.sentLine(send({ by: { role: 'OFFICE', name: 'Office' } }), t)).toBe('Sent by the office · 4:12 pm');
    // An older link's send doesn't count: a new link must go out.
    expect(ok.okPhase(view({ lastSend: send({ oldLink: true }) }))).toBe('NOT_SENT');
  });

  it('MSG-040 a text that didn\'t go out leaves NOT_SENT with one warning line', () => {
    const skipped = ok.okModel(view({ lastSend: send({ channel: 'SMS', state: 'NOT_SENT', reason: 'MOCK_PROVIDER' }) }), MAIN, 'Sana', t);
    expect(skipped).toMatchObject({ phase: 'NOT_SENT', warning: 'Text not sent · texts are off', footer: 'SEND' });
    expect(ok.sendWarning(send({ channel: 'SMS', state: 'FAILED', reason: 'INVALID_NUMBER' }), t)).toBe("Text didn't send · the number looks wrong");
    expect(ok.sendWarning(send({ channel: 'SMS', state: 'FAILED', reason: 'WEIRD' }), t)).toBe("Text didn't send · something went wrong");
    expect(ok.sendWarning(send({ channel: 'SMS', state: 'NOT_SENT', reason: 'LOST' }), t)).toBe("Text didn't send · something went wrong");
  });

  it('MSG-040 SEND and NO_ANSWER follow the server: no sends left, "Finish without answer" only while allowed', () => {
    // Every send used: "No sends left. The office can send it." in place of the send buttons and the count (confirm §2.7).
    const used = ok.okModel(view({ allowedActions: ['NO_ANSWER'], driverSends: { used: 5, limit: 5 }, lastSend: send() }), MAIN, 'Sana', t);
    expect(used).toMatchObject({ phase: 'WAITING', noSends: true, whatsappAgain: false, textButton: false, recipientRow: false, countLine: null, finishWithoutAnswer: true });
    expect(en.driver.ok.noSends).toBe('No sends left. The office can send it.');
    // NOT_SENT without SEND: the footer is the next step, no dead "Send on WhatsApp".
    expect(ok.okModel(view({ allowedActions: [], driverSends: { used: 5, limit: 5 } }), MAIN, 'Sana', t)).toMatchObject({ footer: 'NEXT', noSends: true, countLine: null, finishWithoutAnswer: false });
    // The trip closed (U-24: SEND withheld below the count): the same line, so the driver knows the office sends it now.
    expect(ok.okModel(view({ allowedActions: [], driverSends: { used: 1, limit: 5 } }), MAIN, 'Sana', t)).toMatchObject({ footer: 'NEXT', noSends: true, countLine: null, recipientRow: false });
    // While he can send: the count, never "No sends left".
    expect(ok.okModel(view({ driverSends: { used: 4, limit: 5 }, lastSend: send() }), MAIN, 'Sana', t)).toMatchObject({ noSends: false, countLine: '4 of 5 sent' });
    expect(en.driver.ok.noAnswer).toEqual({
      open: 'Finish without answer',
      title: 'Finish without answer?',
      body: 'The shop and the office will see it.',
      confirm: 'Finish without answer',
      keep: 'Keep waiting',
    });
  });

  it('MSG-040 ANSWERED, CLOSED and LINK_CLOSED: the answer\'s chip, "Finished without answer", "Link closed"', () => {
    const answered = ok.okModel(
      view({ status: 'ANSWERED', response: 'YES', answeredBy: { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SHARED' } }),
      MAIN,
      'Sana',
      t,
    );
    expect(answered).toMatchObject({ phase: 'ANSWERED', footer: 'NEXT', recipientRow: false, finishWithoutAnswer: false });
    expect(answered.strip).toMatchObject({ answer: 'YES', message: 'Customer: all received', detail: 'Confirmed by Ali · other person' });
    const closed = ok.okModel(view({ noAnswer: { at: '2026-12-09T11:20:00.000Z', source: 'DRIVER', byName: 'Kashif' }, caseOpen: true }), MAIN, 'Sana', t);
    expect(closed.strip).toMatchObject({ message: 'Finished without answer', detail: 'The office will look into it.' });
    expect(closed).toMatchObject({ phase: 'CLOSED', footer: 'NEXT', finishWithoutAnswer: false });
    const expired = ok.okModel(view({ status: 'EXPIRED', allowedActions: ['NO_ANSWER'] }), MAIN, 'Sana', t);
    expect(expired).toMatchObject({ phase: 'LINK_CLOSED', footer: 'NEXT', finishWithoutAnswer: true, recipientRow: false });
    expect(expired.strip?.message).toBe('Link closed');
  });

  it('MSG-040 the screen polls every 5 s while the link is open, keeps one Idempotency-Key per send intent, and opens WhatsApp', () => {
    expect(keys.POLL_MS.customerOk).toBe(5_000);
    expect(keys.qk.driver.confirmation('order-1')).toEqual(['driver', 'confirmation', 'order-1']);
    const screen = read('screens/driver/customerOk/CustomerOkScreen.tsx');
    expect(screen).toMatch(/refetchInterval: \(query\) => \(query\.state\.data\?\.status === 'PENDING' \? poll : false\)/);
    expect(screen).toMatch(/const whatsappKey = useIdempotencyKey\(\[orderId, 'WHATSAPP', chosen\?\.key \?\? null\]\);/);
    expect(screen).toMatch(/key\.renew\(\);/);
    expect(screen).toMatch(/Linking\.openURL\(result\.whatsappUrl\)/);
    expect(screen).toMatch(/if \(phase === 'ANSWERED'\) playScanFeedback\('complete'\);/);
    expect(read('screens/driver/customerOk/confirmApi.ts')).toMatch(/withIdempotencyKey\(idempotencyKey\)/);
    // The back arrow says where it goes (walkthrough id driver.customerOk.back).
    expect(screen).toMatch(/accessibilityLabel=\{backLabel\}\s*testID="driver\.customerOk\.back"/);
    expect(screen).toMatch(/const backLabel = t\('driver\.steps\.backToTrip'\);/);
  });

  it('MSG-040 the step follows a visit only while confirmation is on and the server sent its confirm (U-19)', () => {
    const confirm: StopConfirmDto = { status: 'PENDING', response: null, noAnswer: false, caseOpen: false, sendsUsed: 0, sendsLimit: 5 };
    expect(visits.opensCustomerOk(true, { confirm })).toBe(true);
    expect(visits.opensCustomerOk(false, { confirm })).toBe(false);
    expect(visits.opensCustomerOk(true, { confirm: null })).toBe(false);
    expect(visits.opensCustomerOk(true, {})).toBe(false);
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(/if \(opensCustomerOk\(config\.features\.confirmations, result\)\) \{[\s\S]*?navigation\.replace\('CustomerOk', \{ tripId, stopId \}\);/);
    expect(read('navigation/DriverStack.tsx')).toMatch(/CustomerOk: \{ tripId: string; stopId: string \};/);
  });
});

describe('MSG-041 Driver app: "Send to" picks main, second number, other people or someone else; wrong and staff numbers blocked', () => {
  it('MSG-041 the rows: the customer\'s numbers, then other people with their last answer, blocked rows with their chip, "Someone else" last', () => {
    const staff = option({ key: 'contact-guard', kind: 'OTHER', contactId: 'contact-guard', name: 'Guard', phoneDisplay: '0345 1000001', blocked: 'STAFF', smsOk: false });
    const rows = recipients.recipientRows([ALI, MAIN, SECOND, staff], 'MAIN', 'Sana', t);
    expect(rows.map((row) => [row.key, row.section, row.title, row.subtitle, row.blocked, row.answer, row.selected])).toEqual([
      ['MAIN', 'CUSTOMER', 'Sana', '0300 1234567 · Customer', null, null, true],
      ['SECOND', 'CUSTOMER', 'Second number', '0321 1234567', null, null, false],
      ['contact-ali', 'OTHERS', 'Ali', '0301 2345678 · Other person', null, 'YES', false],
      ['contact-guard', 'OTHERS', 'Guard', '0345 1000001 · Other person', 'Staff number', null, false],
      [recipients.SOMEONE_ELSE, 'ACTION', 'Someone else', null, null, null, false],
    ]);
    const bad = option({ key: 'MAIN', kind: 'MAIN', name: 'Sana', phoneE164: null, phoneDisplay: '042 1234567', blocked: 'INVALID_NUMBER', smsOk: false });
    expect(recipients.recipientRows([bad], 'MAIN', 'Sana', t)[0]).toMatchObject({ blocked: 'Number looks wrong', selected: false });
    // Only "Someone else" with no numbers at all.
    expect(recipients.recipientRows([], null, 'Sana', t).map((row) => row.key)).toEqual([recipients.SOMEONE_ELSE]);
    // The sheet renders these rows (a blocked row can't be picked; "Someone else" closes it first).
    const sheet = read('screens/driver/customerOk/RecipientSheet.tsx');
    expect(sheet).toMatch(/const rows = recipientRows\(options, selectedKey, customerName, t\);/);
    expect(sheet).toMatch(/disabled: row\.blocked !== null,/);
  });

  it('MSG-041 the default pick: the driver\'s own (kept for the app run) while usable, else the view\'s default, else nobody', () => {
    expect(recipients.chosenRecipient([MAIN, SECOND, ALI], null, 'MAIN')).toBe(MAIN);
    expect(recipients.chosenRecipient([MAIN, SECOND, ALI], ALI, 'MAIN')).toBe(ALI);
    // A person just saved through "Someone else" counts before the view lists them.
    const fresh = option({ key: 'contact-new', kind: 'OTHER', contactId: 'contact-new', name: 'Bilal' });
    expect(recipients.chosenRecipient([MAIN], fresh, 'MAIN')).toBe(fresh);
    // A kept pick that became a staff number falls back to the default; a blocked default is nobody.
    const nowStaff = { ...ALI, blocked: 'STAFF' as const };
    expect(recipients.chosenRecipient([MAIN, nowStaff], ALI, 'MAIN')).toBe(MAIN);
    expect(recipients.chosenRecipient([{ ...MAIN, blocked: 'INVALID_NUMBER' as const }], null, 'MAIN')).toBeNull();
    // What a pick sends: MAIN, SECOND, or the saved person.
    expect(recipients.recipientInput(MAIN)).toEqual({ kind: 'MAIN' });
    expect(recipients.recipientInput(SECOND)).toEqual({ kind: 'SECOND' });
    expect(recipients.recipientInput(ALI)).toEqual({ kind: 'OTHER', contactId: 'contact-ali' });
    // The row on the step.
    expect(recipients.recipientLine(ALI, 'Sana', t)).toEqual({ title: 'To Ali · 0301 2345678', subtitle: 'Other person' });
    expect(recipients.recipientLine(SECOND, 'Sana', t)).toEqual({ title: 'To Sana · 0321 1234567', subtitle: 'Second number' });
    expect(recipients.recipientLine(MAIN, 'Sana', t)).toEqual({ title: 'To Sana · 0300 1234567', subtitle: null });
  });

  it('MSG-041 "Someone else": a name (typed or one tap) and a mobile; a refused number shows under it', () => {
    expect(recipients.SOMEONE_QUICK.map((quick) => translate(`driver.ok.someone.quick.${quick}`))).toEqual(['Family', 'Neighbour', 'Guard', 'Worker']);
    expect(recipients.someoneElseProblems('', '301 2345678')).toEqual({ name: true, phone: false });
    expect(recipients.someoneElseProblems('Ali', '12345')).toEqual({ name: false, phone: true });
    expect(recipients.someoneElseProblems('Ali', '301 2345678')).toEqual({ name: false, phone: false });
    expect(recipients.someoneElseErrorPlace('CLIENT_PHONE_IS_STAFF')).toBe('PHONE');
    expect(recipients.someoneElseErrorPlace('CLIENT_PHONE_INVALID')).toBe('PHONE');
    expect(recipients.someoneElseErrorPlace('CONFIRM_CLOSED')).toBe('CLOSE');
    expect(recipients.someoneElseErrorPlace('RATE_LIMITED')).toBe('LINE');
    expect(en.driver.ok.someone.nameRequired).toBe('Write a name or tap one.');
    // It saves the person (POST …/recipients NEW) and the pick is theirs; never a sheet on a sheet.
    const screen = read('screens/driver/customerOk/CustomerOkScreen.tsx');
    expect(screen).toMatch(/await pickRecipient\(orderId, \{ kind: 'NEW', name: person\.name, phone: person\.phone \}\)/);
    expect(screen).toMatch(/useRecipientChoice\.getState\(\)\.choose\(orderId, option\);/);
    expect(screen).toMatch(/onSomeoneElse=\{\(\) => \{\s*nextSheet\.current = 'someoneElse';\s*\}\}/);
  });
});

describe('MSG-042 Driver app: "Finish trip" names customers who haven\'t confirmed; with confirmation off there is no step', () => {
  it('MSG-042 the finish sheet\'s line is the neutral one, counting open customer OKs not closed without an answer', () => {
    const confirm = (over: Partial<StopConfirmDto>): StopConfirmDto => ({ status: 'PENDING', response: null, noAnswer: false, caseOpen: false, sendsUsed: 1, sendsLimit: 5, ...over });
    const done = (id: string, seq: number, c: StopConfirmDto | null) => stop(id, seq, 'DONE', delivery({ done: 3 }), c);
    const all = trip([
      loadDone,
      done('sana', 1, confirm({})),
      done('usman', 2, confirm({ status: 'ANSWERED', response: 'YES' })),
      done('ali', 3, confirm({ noAnswer: true, caseOpen: true })),
      done('bilal', 4, confirm({})),
    ]);
    expect(trips.unconfirmedCount(all)).toBe(2);
    expect(translate('driver.trip.finishUnanswered', { count: 1 })).toBe("1 customer hasn't confirmed yet.");
    expect(translate('driver.trip.finishUnanswered', { count: 2 })).toBe("2 customers haven't confirmed yet.");
    // Neutral: true with the trip-end switch on or off (U-18), so it never says what the office will see.
    expect(`${en.driver.trip.finishUnanswered} ${en.driver.trip.finishUnanswered_plural}`).not.toMatch(/office/i);
    // Confirmation off: no visit has a customer OK, so no line and no step.
    expect(trips.unconfirmedCount(trip([loadDone, done('sana', 1, null)]))).toBe(0);
    const sheet = parse('screens/driver/FinishTripSheet.tsx');
    const line = jsx(sheet, 'Text').filter((text) => attributeValue(text, 'testID')?.getText() === '"trip.finishSheet.unconfirmed"');
    expect(line).toHaveLength(1);
    expect(guardsOf(line[0])).toContain('unconfirmed > 0');
    expect(sheet.getFullText()).toMatch(/const unconfirmed = trip\.data \? unconfirmedCount\(trip\.data\) : 0;/);
  });
});

// ---- Change 8: the scan panel ----------------------------------------------------------------------------------------

describe('CYL-010 Driver app "Which maker?" and "Type serial" with ABC / 123', () => {
  it('CYL-010 "Type serial": the S.NO on the number pad with an ABC / 123 toggle, 40 characters', () => {
    expect(en.scan.typed).toMatchObject({
      open: 'Type serial',
      instead: 'Type serial instead',
      label: 'Serial · S.NO',
      placeholder: 'e.g. 240225',
      letters: 'ABC',
      digits: '123',
      lettersA11y: 'Type letters',
      digitsA11y: 'Type numbers',
    });
    const panel = read('ui/scan/ScanPanel.tsx');
    expect(panel).toMatch(/const TYPED_MAX_LENGTH = 40;/);
    expect(panel).toMatch(/keyboardType=\{typedLetters \? 'default' : 'number-pad'\}/);
    expect(panel).toMatch(/autoCapitalize="characters"/);
    expect(panel).toMatch(/onPress: \(\) => setTypedLetters\(\(letters\) => !letters\),/);
    expect(en.scan.camera.label).toBe("Camera. Point it at the cylinder's QR.");
    expect(en.scan.camera.why).toBe('To read the QR codes.');
  });

  it('CYL-010 "Which maker?" opens on CYLINDER_PICK_MAKER and re-reads the same code, the same way, with the maker', () => {
    expect(en.scan.pickMaker).toEqual({
      title: 'Which maker?',
      body: 'Serial {{serial}} · check the name on it.',
      maker: '{{name}} · {{shortName}}',
      notNow: 'Not now',
    });
    const panel = read('ui/scan/ScanPanel.tsx');
    expect(panel).toMatch(/if \(!last \|\| last\.kind !== 'refused' \|\| last\.code !== 'CYLINDER_PICK_MAKER'\) return;/);
    expect(panel).toMatch(
      /loop\.read\(asked\.scan\.code, \{\s*entryMethod: asked\.scan\.entryMethod,\s*returnState: asked\.scan\.returnState,\s*intent: asked\.scan\.intent,\s*makerId: maker\.id,\s*deliberate: true,/,
    );
    // The camera waits while the sheet is open; "Not now" leaves the red strip.
    expect(panel).toMatch(/complete !== true && pick === null;/);
    const sheet = parse('ui/scan/PickMakerSheet.tsx');
    expect(jsx(sheet, 'Button').map((button) => attributeValue(button, 'label')?.getText())).toEqual([
      "t('scan.pickMaker.maker', { name: maker.name, shortName: maker.shortName })",
      "t('common.actions.callOffice')",
      "t('scan.pickMaker.notNow')",
    ]);
    // Every scan body carries the picked maker: the trip's, the refill's (and the shop's receive reads ScanRead.makerId).
    expect(trips.tripScanBody('stop-1', 'LOAD', readOf({ makerId: 'maker-bet' }))).toMatchObject({ action: 'LOAD', makerId: 'maker-bet' });
    expect(trips.tripScanBody('stop-1', 'LOAD', readOf())).not.toHaveProperty('makerId');
    expect(trips.tripScanBody('stop-1', 'TAKE_BACK', readOf())).toMatchObject({ returnState: 'EMPTY' });
    expect(read('screens/driver/refillModel.ts')).toMatch(/if \(read\.makerId\) body\.makerId = read\.makerId;/);
  });
});

// ---- The copy ---------------------------------------------------------------------------------------------------------

/** Every string under a resource node, with its key. */
function strings(node: unknown, prefix: string): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => strings(value, prefix ? `${prefix}.${key}` : key));
}

/** The keys U1 adds (U-31): the driver's customer OK, the visit's new words, Load, Unload, the trip, and scan. */
const NEW_COPY: Record<string, string> = {
  'driver.trip.toUnload': '{{count}} to unload',
  'driver.trip.finishUnanswered': "{{count}} customer hasn't confirmed yet.",
  'driver.trip.finishUnanswered_plural': "{{count}} customers haven't confirmed yet.",
  'driver.load.added': '{{name}} added to this trip',
  'driver.load.added_plural': '{{count}} customers added to this trip',
  'driver.load.noCustomers': 'No customers left on this trip.',
  'driver.unload.keep': 'Keep {{count}} full for your customers.',
  'driver.unload.nothingNow': 'Nothing to unload now.',
  'driver.visit.doneDelivering': 'Done delivering',
  'driver.visit.delivered': 'Delivered',
  'driver.visit.undo': 'Undo',
  'driver.visit.undoA11y': 'Undo {{shortCode}}',
  'driver.visit.undoScan': 'Scan {{shortCode}} to put it back on the van.',
  'driver.visit.undoCancel': 'Cancel',
  'driver.visit.undone': '{{shortCode}} back on the van',
  'driver.visit.deliveredOf': 'Delivered {{given}} of {{ordered}}',
  'driver.visit.edit': 'Edit',
  'driver.visit.editA11y': 'Change what was delivered',
  'driver.visit.lockedUndo': 'Undo the delivered ones to use this.',
  'driver.visit.giveShort.title': 'Delivered {{given}} of {{ordered}}',
  'driver.visit.giveShort.note': 'What happened?',
  'driver.visit.giveShort.confirm': 'Done delivering',
  'driver.visit.giveShort.cancel': 'Go back',
  'driver.ok.title': 'Ask {{name}} to confirm',
  'driver.ok.row': "Customer's OK",
  'driver.ok.waiting': 'Waiting for {{name}}',
  'driver.ok.sent.WHATSAPP': 'Sent on WhatsApp · {{time}}',
  'driver.ok.sent.SMS': 'Text sent · {{time}}',
  'driver.ok.sending': 'Sending text…',
  'driver.ok.textOff': 'Text not sent · texts are off',
  'driver.ok.byOffice': 'Sent by the office · {{time}}',
  'driver.ok.byOther': 'Confirmed by {{name}} · other person',
  'driver.ok.closed': 'Finished without answer',
  'driver.ok.linkClosed': 'Link closed',
  'driver.ok.pick': 'Pick a number',
  'driver.ok.kind.SECOND': 'Second number',
  'driver.ok.kind.OTHER': 'Other person',
  'driver.ok.count': '{{used}} of {{limit}} sent',
  'driver.ok.noSends': 'No sends left. The office can send it.',
  'driver.ok.sheet.title': 'Send to',
  'driver.ok.sheet.customer': '{{phone}} · Customer',
  'driver.ok.sheet.second': 'Second number',
  'driver.ok.sheet.others': 'Other people',
  'driver.ok.sheet.other': '{{phone}} · Other person',
  'driver.ok.sheet.badNumber': 'Number looks wrong',
  'driver.ok.sheet.staff': 'Staff number',
  'driver.ok.sheet.someoneElse': 'Someone else',
  'driver.ok.someone.title': 'Someone else',
  'driver.ok.someone.name': 'Name',
  'driver.ok.someone.mobile': 'Mobile number',
  'driver.ok.someone.use': 'Use this number',
  'driver.ok.someone.saving': 'Saving…',
  'driver.ok.someone.back': 'Go back',
  'scan.pickMaker.title': 'Which maker?',
};

/** UX_PRINCIPLES §5.3's banned words as they could appear in this copy ("Customer's OK" names the step). */
const BANNED = /\b(ledger|reconcil\w*|idempoten\w*|payload|enum|uuid|hand(ed)? over|hand back|client|admin|fee|charged|debit|deducted|credit(ed)?|on hold|held|pending|failed|mismatch|holder|custody|case|module|pilot|run|payer|stage|quote|business day|otp|submit|invalid|error|job|no internet)\b/i;

describe('UXQ-035 The batch\'s new driver copy: every key there, in plain words', () => {
  it('UXQ-035 every new key exists with its words (U-31), and the removed one is gone', () => {
    for (const [key, english] of Object.entries(NEW_COPY)) expect([key, lookup(key)]).toEqual([key, english]);
    expect(lookup('driver.trip.onVan')).toBeUndefined();
  });

  it('UXQ-035 every literal key the driver screens and the scan panel ask for is in the English copy', () => {
    const files = [
      ...fs.readdirSync(DRIVER).filter((file) => /\.tsx?$/.test(file)).map((file) => `screens/driver/${file}`),
      ...fs.readdirSync(CUSTOMER_OK).filter((file) => /\.tsx?$/.test(file)).map((file) => `screens/driver/customerOk/${file}`),
      'ui/scan/ScanPanel.tsx',
      'ui/scan/PickMakerSheet.tsx',
      'navigation/DriverStack.tsx',
    ];
    const missing: string[] = [];
    for (const file of files) {
      const source = parse(file);
      for (const call of findAll(source, ts.isCallExpression)) {
        if (call.expression.getText() !== 't') continue;
        const first = call.arguments[0];
        if (first && ts.isStringLiteral(first) && lookup(first.text) === undefined && lookup(`${first.text}_plural`) === undefined) {
          missing.push(`${file}: ${first.text}`);
        }
        // `t(\`driver.ok.failReason.${code}\`)`: the part before the first placeholder names an object of words.
        if (first && ts.isTemplateExpression(first)) {
          const head = first.head.text.replace(/\.$/, '');
          if (typeof lookup(head) !== 'object') missing.push(`${file}: ${first.getText()}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('UXQ-035 no banned word in the driver and scan copy (UX_PRINCIPLES §5.3)', () => {
    const words = [...strings(en.driver, 'driver'), ...strings(en.scan, 'scan')];
    expect(words.length).toBeGreaterThan(200);
    expect(words.filter(([, text]) => BANNED.test(text))).toEqual([]);
    // The step and the sheets keep within the phone's budget: a title of 6 words, a button of 3.
    const fixed = (text: string) => text.replace(/\{\{\w+\}\}/g, '').split(/[\s·]+/).filter(Boolean).length;
    expect(fixed(en.driver.ok.noAnswer.title)).toBeLessThanOrEqual(6);
    for (const label of [en.driver.ok.btn.whatsapp, en.driver.ok.btn.sms, en.driver.ok.someone.use, en.driver.visit.doneDelivering, en.driver.ok.noAnswer.open]) {
      expect(fixed(label)).toBeLessThanOrEqual(3);
    }
  });
});
