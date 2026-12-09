/**
 * b1208 review (rv3 MOB-1, MOB-2, MOB-X1; rv5 OWN-4), the driver and shop apps: regression tests for the fixes in the
 * visit screen, the scan panel and the order and trip rows. They are the skeptics' probes
 * (review/probes/mobile-apps/zz-rv3-mob-visit-step-switch.spec.ts and review/probes/owner-intent/zz-rv5-own4-list-label
 * .spec.ts) with the expectations flipped. The read loop's own tests (the hold, the "Not saved" match, the count of
 * reads not saved) are in apps/mobile/src/ui/scan/__tests__/scanReducer.review.spec.ts.
 *
 * The phone has no UI test runner: the rules run as plain logic (visitModel.ts, tripModel.ts, confirm/cardModel.ts)
 * with the English copy, and the screens are read as syntax trees, the way mobile-b1208-driver.spec.ts reads them.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { OrderConfirmationSummary, StopConfirmDto, StopProgress } from '@smartfleet/shared-types';

const APPS = path.resolve(__dirname, '..', '..', '..', '..');
const MOBILE_SRC = path.join(APPS, 'mobile', 'src');
const DRIVER = path.join(MOBILE_SRC, 'screens', 'driver');

/* eslint-disable @typescript-eslint/no-var-requires */
const visits = require(path.join(DRIVER, 'visitModel.ts')) as typeof import('../../../../mobile/src/screens/driver/visitModel');
const trips = require(path.join(DRIVER, 'tripModel.ts')) as typeof import('../../../../mobile/src/screens/driver/tripModel');
const cardModel = require(path.join(MOBILE_SRC, 'screens', 'distributor', 'confirm', 'cardModel.ts')) as typeof import('../../../../mobile/src/screens/distributor/confirm/cardModel');
const { en } = require(path.join(MOBILE_SRC, 'i18n', 'en', 'index.ts')) as typeof import('../../../../mobile/src/i18n/en');
/* eslint-enable @typescript-eslint/no-var-requires */

type TripDetail = import('../../../../mobile/src/screens/driver/tripModel').TripDetail;
type TripStop = import('../../../../mobile/src/screens/driver/tripModel').TripStop;
type DeliveryProgress = import('../../../../mobile/src/screens/driver/tripModel').DeliveryProgress;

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

/** Fixed words a person reads (UX_PRINCIPLES §6): placeholders don't count. */
const words = (text: string) => text.replace(/\{\{\w+\}\}/g, '').split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length;

// ---- Syntax-tree helpers (as mobile-b1208-driver.spec.ts) --------------------------------------------------------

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

function attributeText(element: JsxTag, name: string): string | undefined {
  const property = element.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
  const init = property?.initializer;
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init.getText();
  return ts.isJsxExpression(init) ? init.expression?.getText() : undefined;
}

function declaration(source: ts.SourceFile, name: string): ts.VariableDeclaration {
  const found = findAll(source, (node): node is ts.VariableDeclaration => ts.isVariableDeclaration(node) && node.name.getText() === name);
  expect([name, found.length]).toEqual([name, 1]);
  return found[0];
}

/** The body text of `const name = (…) => {…}` in the file. */
function arrowBody(source: ts.SourceFile, name: string): string {
  const init = declaration(source, name).initializer;
  if (!init || !ts.isArrowFunction(init)) throw new Error(`${name} is not an arrow function`);
  return init.body.getText();
}

/** The body text of `const name = useCallback((…) => {…}, […])` in the file. */
function callbackBody(source: ts.SourceFile, name: string): string {
  const init = declaration(source, name).initializer;
  if (!init || !ts.isCallExpression(init) || init.expression.getText() !== 'useCallback') throw new Error(`${name} is not a useCallback`);
  const fn = init.arguments[0];
  if (!fn || !ts.isArrowFunction(fn)) throw new Error(`${name}'s callback is not an arrow function`);
  return fn.body.getText();
}

/** The interface's member names, in order. */
function members(source: ts.SourceFile, name: string): string[] {
  const found = findAll(source, (node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.getText() === name);
  expect(found).toHaveLength(1);
  return found[0].members.map((member) => member.name?.getText() ?? '');
}

// ---- Fixtures ---------------------------------------------------------------------------------------------------

const SIZE = 'type-118';

function delivery(done: number, needed = 3): DeliveryProgress {
  return {
    type: 'DELIVERY',
    give: {
      lines: [{ cylinderTypeId: SIZE, sizeLabel: '11.8 kg', needed, done }],
      doneCount: done,
      neededCount: needed,
      complete: done >= needed,
      items: [],
    },
    takeBack: { expected: 3, count: 0, byState: { EMPTY: 0, PART_FILLED: 0, FULL: 0 }, items: [], unlabelled: [] },
    canFinish: done > 0,
    blockers: [],
  } as unknown as DeliveryProgress;
}

function stop(progress: DeliveryProgress): TripStop {
  return { id: 'sana', seq: 1, type: 'DELIVERY', stopType: 'DELIVERY', status: 'ARRIVED', title: 'Sana', orderId: 'order-sana', progress: progress as unknown as StopProgress, confirm: null } as unknown as TripStop;
}

function trip(visit: TripStop): TripDetail {
  const load = { id: 'load', seq: 0, type: 'STORE_PICKUP', stopType: 'STORE_PICKUP', status: 'DONE', title: 'load', orderId: null, progress: null, confirm: null };
  return {
    id: 'trip-1',
    status: 'IN_PROGRESS',
    stops: [load, visit],
    orders: [{ id: 'order-sana', status: 'IN_TRANSIT', client: { name: 'Sana' }, distributor: { code: 'AG' }, lines: [] }],
    van: null,
    allowedActions: [],
  } as unknown as TripDetail;
}

// ---- MOB-1: the driver's own step changes ---------------------------------------------------------------------------

describe('RV-MOB-1 The driver\'s own step changes ask first while the step\'s scans aren\'t saved', () => {
  it('DRV-074 RV-MOB-1 the R14 Undo of the last one given ends the Take back pin (Deliver comes back), so it leaves the step; with more given it stays', () => {
    expect(visits.undoLeavesTakeBack(delivery(1))).toBe(true);
    expect(visits.undoLeavesTakeBack(delivery(2))).toBe(false);
    expect(visits.undoLeavesTakeBack(delivery(3))).toBe(false);
    expect(visits.undoLeavesTakeBack(null)).toBe(true);
    // After that undo: none given, the pin no longer holds and the phase (the screen's key) is Deliver again.
    const none = stop(delivery(0));
    expect(visits.visitPhase(trip(none), none, 'TAKE_BACK')).toBe('DELIVER');
    expect(visits.pinLapsed(delivery(0), 'TAKE_BACK')).toBe(true);
    const one = stop(delivery(1));
    expect(visits.visitPhase(trip(one), one, 'TAKE_BACK')).toBe('TAKE_BACK');
  });

  it('DRV-074 RV-MOB-1 "Done delivering" asks before it does anything (so the give-short sheet\'s confirm never drops a scan), then reads the visit again (the probe, flipped)', () => {
    const screen = parse('screens/driver/VisitScreen.tsx');
    const done = arrowBody(screen, 'pressDoneDelivering');
    // The probe found no look at the scans not saved; now the question comes first.
    expect(done).toMatch(/if \(!\(await mayLeaveStep\(\)\)\) return;/);
    const ask = done.indexOf('await mayLeaveStep()');
    for (const step of ["dispatchUndo({ type: 'leave' })", "useVisitStore.getState().setPin(stopId, 'TAKE_BACK')", "openGiveSheet('DONE_DELIVERING'"]) {
      expect([step, done.indexOf(step) > ask]).toEqual([step, true]);
    }
    // After the answer it goes on with the visit as it is then, and only while still delivering.
    expect(done).toMatch(/const current = visitRef\.current;/);
    expect(done).toMatch(/if \(!current \|\| phaseRef\.current !== 'DELIVER'\) return;/);
    expect(done).toMatch(/const state = doneDeliveringState\(current\);/);
    // The give-short sheet's "Done delivering" (confirmGiveShort pins Take back) opens only from there.
    expect(screen.getFullText().match(/openGiveSheet\('DONE_DELIVERING'/g)).toHaveLength(1);
    const button = jsx(screen, 'Button').filter((b) => attributeText(b, 'label') === "t('driver.visit.doneDelivering')");
    expect(button).toHaveLength(1);
    expect(attributeText(button[0], 'onPress')).toBe('() => void pressDoneDelivering()');
  });

  it('DRV-074 RV-MOB-1 Edit asks first, then pins Deliver', () => {
    const screen = parse('screens/driver/VisitScreen.tsx');
    const edit = arrowBody(screen, 'pressEdit');
    expect(edit).toMatch(/void mayLeaveStep\(\)\.then\(\(leave\) => \{\s*if \(leave\) onEdit\(\);\s*\}\);/);
    // Both take-back notices' Edit run it; Edit itself still pins Deliver.
    const notices = jsx(screen, 'NoticeStrip').filter((strip) => attributeText(strip, 'testID') === '"visit.delivered"');
    expect(notices).toHaveLength(2);
    for (const notice of notices) {
      expect(attributeText(notice, 'action')).toMatch(/onPress: pressEdit, testID: 'visit\.edit'/);
      expect(attributeText(notice, 'action')).not.toMatch(/onPress: onEdit/);
    }
    expect(screen.getFullText()).toMatch(/onEdit=\{\(\) => useVisitStore\.getState\(\)\.setPin\(stopId, 'DELIVER'\)\}/);
  });

  it('DRV-074 RV-MOB-1 the R14 Undo says when it leaves the step, and the panel asks before it runs; "Stay and retry" keeps the refusal and its Undo', () => {
    const screen = read('screens/driver/VisitScreen.tsx');
    expect(screen).toMatch(/testID: 'visit\.takeBack\.undo',\s*leavesStep: undoLeavesTakeBack\(visitRef\.current\),/);
    const panel = parse('ui/scan/ScanPanel.tsx');
    expect(members(panel, 'RefusalAction')).toContain('leavesStep');
    const run = arrowBody(panel, 'runAction');
    expect(run).toMatch(/if \(!action\.leavesStep \|\| pending === 0\) \{\s*startAction\(action\);\s*return;\s*\}/);
    expect(run).toMatch(/setAsking\(true\);\s*void askLeaveUnsaved\(pending, t\)\.then\(\(leave\) => \{/);
    expect(run).toMatch(/if \(leave\) startAction\(action\);/);
    // The strip's button runs it (through the question when it applies).
    expect(read('ui/scan/ScanPanel.tsx')).toMatch(/onPress=\{\(\) => runAction\(action as RefusalAction\)\}/);
  });

  it('DRV-074 RV-MOB-1 the question: the step panel\'s count of scans not saved, the words of leaving the screen, and the camera waits', () => {
    const screen = parse('screens/driver/VisitScreen.tsx');
    const may = callbackBody(screen, 'mayLeaveStep');
    expect(may).toMatch(/const count = unsavedReads\.current;\s*if \(count === 0\) return true;/);
    expect(may).toMatch(/setAskingLeave\(true\);\s*try \{\s*return await askLeaveUnsaved\(count, t\);\s*\} finally \{\s*setAskingLeave\(false\);/);
    expect(callbackBody(screen, 'onPendingReads')).toMatch(/unsavedReads\.current = count;/);
    expect(screen.getFullText()).toMatch(/cameraActive=\{focused && sheet === null && !askingLeave\}/);
    // Both steps' panels report their scans not saved to the screen.
    const panels = jsx(screen, 'ScanPanel');
    expect(panels.map((panel) => [attributeText(panel, 'step'), attributeText(panel, 'onPendingChange')])).toEqual([
      ['"HANDOVER"', 'onPendingReads'],
      ['"TAKE_BACK"', 'onPendingReads'],
    ]);
    // The same question as leaving the screen (rule 7), in one place.
    const ask = read('ui/scan/ScanPanel.tsx');
    expect(ask).toMatch(
      /export async function askLeaveUnsaved\(count: number, t: TFunction\): Promise<boolean> \{\s*const \{ confirmed \} = await confirm\(\{\s*title: t\('scan\.unsaved\.title', \{ count \}\),\s*body: t\('scan\.unsaved\.body', \{ count \}\),\s*confirmLabel: t\('scan\.unsaved\.leave'\),\s*confirmTone: 'danger',\s*cancelLabel: t\('scan\.unsaved\.stay'\),/,
    );
    expect(translate('scan.unsaved.title', { count: 1 })).toBe('1 scan not saved');
    expect(translate('scan.unsaved.body', { count: 1 })).toBe("Leave now and it's lost.");
    expect([translate('scan.unsaved.leave'), translate('scan.unsaved.stay')]).toEqual(['Leave', 'Stay and retry']);
    // The visit screen asks through it, never its own confirm (DRV-072: nothing on the screen confirms an Undo tap).
    expect(screen.getFullText()).not.toMatch(/confirm\(/);
  });

  it('DRV-074 RV-MOB-1 the panel counts the scan being sent, tells the screen, and says 0 when it goes; leaving the screen asks with the same count (the probe, flipped)', () => {
    const source = parse('ui/scan/ScanPanel.tsx');
    const panel = source.getFullText();
    // The probe pinned the old count (Not saved + waiting) and a panel that reported nothing.
    expect(panel).toMatch(/const pending = pendingReads\(state\);/);
    expect(panel).not.toMatch(/state\.unsaved\.length \+ state\.waiting\.length/);
    expect(members(source, 'ScanPanelProps')).toEqual(expect.arrayContaining(['onPendingChange', 'cameraHold']));
    expect(panel).toMatch(/useEffect\(\(\) => \{\s*onPendingChangeRef\.current\?\.\(pending\);\s*\}, \[pending\]\);/);
    expect(panel).toMatch(/useEffect\(\s*\(\) => \(\) => \{\s*onPendingChangeRef\.current\?\.\(0\);\s*\},\s*\[\],\s*\);/);
    // Leaving the screen is still guarded by beforeRemove, now with the same count and the shared question.
    expect(panel.match(/addListener\(/g)).toHaveLength(1);
    expect(panel).toMatch(/navigation\.addListener\('beforeRemove'[\s\S]*?void askLeaveUnsaved\(pending, t\)\.then\(\(leave\) => \{[\s\S]*?if \(leave\) navigation\.dispatch\(event\.data\.action\);/);
  });
});

// ---- MOB-2, MOB-X1: "Which maker?" and the label still in view ------------------------------------------------------

describe('RV-MOB-2 RV-MOB-X1 "Which maker?" closed with the cylinder in view: its label stays held, across the camera\'s stop and the visit\'s steps', () => {
  it('CYL-020 RV-MOB-2 a pick re-reads with the maker, then holds the label; RV-MOB-X1 "Not now" (and Back, Call office) holds it too', () => {
    const source = parse('ui/scan/ScanPanel.tsx');
    const pick = arrowBody(source, 'pickMaker');
    expect(pick).toMatch(/makerId: maker\.id,\s*deliberate: true,[\s\S]*?\}\);\s*holdAsked\(asked\);/);
    const close = arrowBody(source, 'closePick');
    expect(close).toMatch(/const asked = pick;\s*setPick\(null\);\s*if \(asked\) holdAsked\(asked\);/);
    // The label as the camera reads it: the QR text, or for a typed serial the serial the refusal names (the QR holds it).
    expect(arrowBody(source, 'holdAsked')).toMatch(/loop\.hold\(asked\.scan\.entryMethod === 'QR' \? asked\.scan\.code : asked\.serial\);/);
    const sheets = jsx(source, 'PickMakerSheet');
    expect(sheets).toHaveLength(1);
    expect(attributeText(sheets[0], 'onPick')).toBe('pickMaker');
    expect(attributeText(sheets[0], 'onClose')).toBe('closePick');
  });

  it('CYL-020 RV-MOB-2 the loop is told when the camera stops and starts, so the hold outlasts the sheet\'s pause', () => {
    const panel = read('ui/scan/ScanPanel.tsx');
    expect(panel).toMatch(/const cameraOn = allowed && active && appActive && !cameraFailed && !asking && complete !== true && pick === null;/);
    expect(panel).toMatch(/useEffect\(\(\) => \{\s*loop\.camera\(cameraOn\);\s*\}, \[loop, cameraOn\]\);/);
    // The panel's loop holds its label in the screen's hold when there is one.
    expect(panel).toMatch(/newScanId: newRequestId,\s*hold: cameraHold,/);
  });

  it('CYL-020 RV-MOB-2 the visit\'s Deliver and Take back panels share one hold, so Take back\'s camera ignores the last label given', () => {
    const screen = parse('screens/driver/VisitScreen.tsx');
    expect(screen.getFullText()).toMatch(/const \[cameraHold\] = useState<CameraHold>\(createCameraHold\);/);
    // Keyed by phase: each step mounts its own panel, both on the same hold.
    expect(attributeText(jsx(screen, 'DriverScreen')[0], 'key')).toBe("phase ?? 'none'");
    expect(jsx(screen, 'ScanPanel').map((panel) => attributeText(panel, 'cameraHold'))).toEqual(['cameraHold', 'cameraHold']);
  });
});

// ---- OWN-4: owner rule 7's label on the lists -----------------------------------------------------------------------

describe('RV-OWN-4 Another person\'s answer never reads as the customer\'s own on the order and trip rows', () => {
  const answered = (over: Partial<OrderConfirmationSummary> = {}): OrderConfirmationSummary => ({
    status: 'ANSWERED',
    response: 'YES',
    caseOpen: false,
    noAnswer: false,
    byOther: true,
    ...over,
  });

  it('CNF-062 RV-OWN-4 the shop\'s order row (My orders, Home): the answer chip, then the grey "Other person" (the probe, flipped)', () => {
    // The probe: the row could not tell them apart. The chip stays the answer; `answeredByOther` tells them apart.
    expect(cardModel.answerChipOf({ confirmation: answered() })).toBe('YES');
    expect(cardModel.answeredByOther({ confirmation: answered() })).toBe(true);
    expect(cardModel.answeredByOther({ confirmation: answered({ byOther: false }) })).toBe(false);
    expect(cardModel.answeredByOther({ confirmation: answered({ response: 'NO' }) })).toBe(true);
    // Only an answer has someone who gave it; an older server sends no `byOther`.
    expect(cardModel.answeredByOther({ confirmation: answered({ status: 'PENDING', response: null }) })).toBe(false);
    expect(cardModel.answeredByOther({ confirmation: answered({ byOther: undefined }) })).toBe(false);
    expect(cardModel.answeredByOther({ confirmation: null })).toBe(false);
    // The words: owner rule 7's "other person", a chip of at most 3 words, grey (a plain fact).
    expect(en.stages.byOther).toBe('Other person');
    expect(words(en.stages.byOther)).toBeLessThanOrEqual(3);
    const row = read('screens/distributor/shared/OrderRow.tsx');
    expect(row).toMatch(/import \{ answerChipOf, answeredByOther \} from '\.\.\/confirm\/cardModel';/);
    expect(row).toMatch(/const byOtherLabel = answer && answeredByOther\(order\) \? t\('stages\.byOther'\) : undefined;/);
    expect(row).toMatch(/\{byOtherLabel \? <StatusChip tone="neutral" label=\{byOtherLabel\} \/> : null\}/);
    expect(row.indexOf('answer ? <StatusChip')).toBeLessThan(row.indexOf('byOtherLabel ? <StatusChip'));
    // Screen readers hear it too.
    expect(row).toMatch(/const spoken = \[[^\]]*answerLabel, byOtherLabel\]/);
  });

  it('CNF-062 RV-OWN-4 the driver\'s trip row and done visit: StopConfirmDto.byOther adds the grey "Other person" (the probe, flipped)', () => {
    const confirm = (over: Partial<StopConfirmDto> = {}): StopConfirmDto => ({
      status: 'ANSWERED',
      response: 'YES',
      noAnswer: false,
      caseOpen: false,
      sendsUsed: 1,
      sendsLimit: 5,
      byOther: true,
      ...over,
    });
    expect(trips.answerChipOf(confirm())).toBe('YES');
    expect(trips.answeredByOther(confirm())).toBe(true);
    expect(trips.answeredByOther(confirm({ byOther: false }))).toBe(false);
    expect(trips.answeredByOther(confirm({ byOther: undefined }))).toBe(false);
    expect(trips.answeredByOther(confirm({ status: 'PENDING', response: null }))).toBe(false);
    expect(trips.answeredByOther(null)).toBe(false);
    // The shared type carries it (the server fills it).
    const types = fs.readFileSync(path.resolve(APPS, '..', 'packages', 'shared-types', 'src', 'confirmation.types.ts'), 'utf8');
    expect(/export interface StopConfirmDto \{([^}]*)\}/.exec(types)?.[1] ?? '').toMatch(/byOther\?: boolean;/);
    // The trip row: after the answer chip.
    const row = read('screens/driver/DeliverRow.tsx');
    expect(row).toMatch(/const byOther = answer !== null && answeredByOther\(stop\.confirm\);/);
    expect(row).toMatch(/\{byOther \? <StatusChip tone="neutral" label=\{t\('stages\.byOther'\)\} testID=\{`trip\.stop\.\$\{stop\.id\}\.byOther`\} \/> : null\}/);
    expect(row.indexOf('answer ? <StatusChip')).toBeLessThan(row.indexOf('byOther ? <StatusChip'));
    // The done visit's "Customer's OK" row.
    const visit = read('screens/driver/VisitScreen.tsx');
    expect(visit).toMatch(/const byOther = answeredByOther\(stop\.confirm\);/);
    expect(visit).toMatch(/<StatusChip kind="answer" value=\{answer\} \/>\s*\{byOther \? <StatusChip tone="neutral" label=\{t\('stages\.byOther'\)\} testID="visit\.customerOk\.byOther" \/> : null\}/);
  });

  it('CNF-062 RV-OWN-4 the phone\'s order and trip rows read byOther (the probe\'s list check, the phone\'s part)', () => {
    const readers = ['screens/distributor/shared/OrderRow.tsx', 'screens/driver/DeliverRow.tsx', 'screens/driver/VisitScreen.tsx'];
    for (const file of readers) expect([file, /\bansweredByOther\(/.test(read(file))]).toEqual([file, true]);
    expect(read('screens/driver/tripModel.ts')).toMatch(/return confirm\?\.status === 'ANSWERED' && confirm\.byOther === true;/);
    expect(read('screens/distributor/confirm/cardModel.ts')).toMatch(/return confirmation\?\.status === 'ANSWERED' && confirmation\.byOther === true;/);
  });
});

// ---- b1208 review gate: the follow-ups across the lanes --------------------------------------------------------

/**
 * After SRV-5 (the server lane) an answer from a number that is no longer the customer's is credited to another person
 * nobody saved: `answeredBy` is OTHER with no name. Every phone place that names the person still says "other person"
 * (owner rule 7) and never shows an empty name. OWN-4: the website, the shop and the driver show the same grey
 * "Other person" chip after the answer chip (UX rule 5: one word for one fact).
 */
describe('RV-SRV-5 RV-OWN-4 Another person with no name still reads "other person", and every app shows the same "Other person" chip', () => {
  type AnsweredBy = import('@smartfleet/shared-types').ConfirmationAnsweredBy;
  type View = import('@smartfleet/shared-types').ConfirmationView;
  type Case = import('@smartfleet/shared-types').CaseDto;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const answeredBy = require(path.join(MOBILE_SRC, 'screens', 'distributor', 'confirm', 'answeredBy.ts')) as typeof import('../../../../mobile/src/screens/distributor/confirm/answeredBy');
  const caseRows = require(path.join(MOBILE_SRC, 'screens', 'distributor', 'cases', 'caseRows.ts')) as typeof import('../../../../mobile/src/screens/distributor/cases/caseRows');
  const ok = require(path.join(DRIVER, 'customerOk', 'customerOkModel.ts')) as typeof import('../../../../mobile/src/screens/driver/customerOk/customerOkModel');
  const { status } = require(path.join(APPS, 'admin-web', 'src', 'i18n', 'en', 'status.ts')) as typeof import('../../../../admin-web/src/i18n/en/status');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const t = translate as unknown as Parameters<typeof answeredBy.answeredByWords>[1];
  const NBSP = ' ';
  /** The customer's old main number answered after the shop changed it: another person, no name. */
  const OLD: AnsweredBy = { kind: 'OTHER', name: null, phoneE164: '+923001234567', source: 'SMS_REPLY' };
  const ALI: AnsweredBy = { ...OLD, name: 'Ali' };
  const SANA: AnsweredBy = { ...OLD, kind: 'MAIN', name: 'Sana' };

  const answeredView = (by: AnsweredBy): View => ({
    orderId: 'order-1',
    orderShortCode: 'AG-0142',
    status: 'ANSWERED',
    response: 'YES',
    comment: null,
    respondedAt: '2026-12-09T11:30:00.000Z',
    expiresAt: '2026-12-12T11:00:00.000Z',
    reach: 'NOT_SENT',
    lastMessage: null,
    customer: { name: 'Sana', phoneDisplay: '0300 7654321', phoneValid: true },
    delivered: [],
    takenBack: [],
    caseOpen: false,
    allowedActions: [],
    answeredBy: by,
  });

  const caseOf = (by: AnsweredBy | null): Case => ({
    id: 'case-1',
    status: 'OPEN',
    kind: 'CUSTOMER_PROBLEM',
    order: { id: 'order-1', shortCode: 'AG-0142' },
    answer: 'NO',
    comment: 'Nothing came',
    takeBack: null,
    noAnswer: null,
    answeredBy: by,
    autoResolved: null,
    customerName: 'Sana',
    distributor: { id: 'dist-1', businessName: 'Ahmed Gas' },
    openedAt: '2026-12-09T11:30:00.000Z',
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    allowedActions: [],
  });

  it('CNF-061 RV-SRV-5 the shop\'s order card says "Confirmed by other person: 0300 1234567", never an empty name', () => {
    const words = (by: AnsweredBy) => {
      const line = answeredBy.answeredByLineOf({ status: 'ANSWERED', answeredBy: by });
      return line ? answeredBy.answeredByWords(line, t) : null;
    };
    expect(words(OLD)).toEqual({ text: `Confirmed by other person: 0300${NBSP}1234567`, tone: 'warning', icon: 'warn', via: 'By text reply' });
    expect(words({ ...OLD, name: '  ' })?.text).toBe(`Confirmed by other person: 0300${NBSP}1234567`);
    expect(words(ALI)?.text).toBe(`Confirmed by other person: Ali, 0300${NBSP}1234567`);
  });

  it('CNF-061 RV-SRV-5 the shop\'s problem row (S15) says "Other person" without a name, "Other person: Ali" with one, nothing for the customer', () => {
    const other = (by: AnsweredBy | null) => caseRows.caseRowOf(caseOf(by), t).other;
    expect(other(OLD)).toBe('Other person');
    expect(other(ALI)).toBe('Other person: Ali');
    expect(other(SANA)).toBeNull();
    expect(other(null)).toBeNull();
  });

  it('CNF-061 RV-SRV-5 the driver\'s Customer\'s OK says "Confirmed by other person" without a name', () => {
    const strip = (by: AnsweredBy) => ok.okModel(answeredView(by), null, 'Sana', t).strip;
    expect(strip(OLD)).toMatchObject({ answer: 'YES', message: 'Customer: all received', detail: 'Confirmed by other person' });
    expect(strip(ALI)?.detail).toBe('Confirmed by Ali · other person');
    expect(strip(SANA)?.detail).toBeNull();
  });

  it('CNF-062 RV-OWN-4 the website (board, drawer, problems), the shop\'s order rows and the driver\'s rows show the same grey "Other person"', () => {
    expect(en.stages.byOther).toBe('Other person');
    expect(status.answeredBy.OTHER).toBe(en.stages.byOther);
    const tones = fs.readFileSync(path.join(APPS, 'admin-web', 'src', 'ui', 'statusTones.ts'), 'utf8');
    expect(tones).toMatch(/answeredBy: \{ OTHER: 'neutral' \}/);
    for (const file of ['screens/distributor/shared/OrderRow.tsx', 'screens/driver/DeliverRow.tsx', 'screens/driver/VisitScreen.tsx']) {
      expect([file, /<StatusChip tone="neutral" label=\{(?:byOtherLabel|t\('stages\.byOther'\))\}/.test(read(file))]).toEqual([file, true]);
    }
  });
});
