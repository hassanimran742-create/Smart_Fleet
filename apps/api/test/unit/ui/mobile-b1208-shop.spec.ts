/**
 * b1208 (the owner's batch of 2026-12-08, BUILD_SPEC §5.2, §7.3 U2): the shop app (APP_VARIANT=distributor).
 *
 * - STR-015: an order that gave fewer than ordered says why, and the take-back reason ("2 of 3 given · Customer
 *   didn't need them", "3 expected · Customer had none", "The office will look into it.").
 * - MSG-017 (rewritten) and CNF-044: the customer answer card is view-only (U-30): the chip ("Not confirmed"),
 *   who answered with how it came, the last send, the no-answer line, "Link open until", and line 8 "Customer's
 *   number looks wrong." with "Fix it" (Edit customer, never a send). The shop's code has no send, share or
 *   new-link call left.
 * - CAS-020: the problem rows of every kind ("Took back 1 of 3", "Finished without answer", "No answer, link
 *   expired"), asked with `type=CASES`.
 * - CUS-019: the second number on Add and Edit customer, the edit button on Customers, the Other people rows.
 * - CYL-009: Cylinders and Add cylinders: the S22b reducer, the month sheet, "Same as last time", the stock lines.
 * - TOP-036 / TOP-037: a top-up sent without its screenshot: S6's "Add screenshot" (one "Back to home" button
 *   whose variant switches), S7's and Home's "Screenshot needed".
 *
 * The phone has no UI test runner: the rules run as plain logic (the pure `.ts` models, with the English copy
 * of `i18n/en`), and the screens are read as syntax trees, as the other mobile specs do.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import type { CaseDto, ConfirmationView, ConfirmSendDto, OrderVisitResultDto, PaymentDto, StampedCylinderDto } from '@smartfleet/shared-types';

const MOBILE_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'src');
const SHOP = path.join(MOBILE_SRC, 'screens', 'distributor');

/* eslint-disable @typescript-eslint/no-var-requires */
const { en } = require(path.join(MOBILE_SRC, 'i18n', 'en', 'index.ts')) as typeof import('../../../../mobile/src/i18n/en');
const visitModel = require(path.join(SHOP, 'shared', 'visit.ts')) as typeof import('../../../../mobile/src/screens/distributor/shared/visit');
const cardModel = require(path.join(SHOP, 'confirm', 'cardModel.ts')) as typeof import('../../../../mobile/src/screens/distributor/confirm/cardModel');
const answeredBy = require(path.join(SHOP, 'confirm', 'answeredBy.ts')) as typeof import('../../../../mobile/src/screens/distributor/confirm/answeredBy');
const caseRows = require(path.join(SHOP, 'cases', 'caseRows.ts')) as typeof import('../../../../mobile/src/screens/distributor/cases/caseRows');
const customerModel = require(path.join(SHOP, 'shared', 'customerModel.ts')) as typeof import('../../../../mobile/src/screens/distributor/shared/customerModel');
const format = require(path.join(SHOP, 'shared', 'format.ts')) as typeof import('../../../../mobile/src/screens/distributor/shared/format');
const cylinders = require(path.join(SHOP, 'cylinders', 'addCylindersModel.ts')) as typeof import('../../../../mobile/src/screens/distributor/cylinders/addCylindersModel');
const months = require(path.join(MOBILE_SRC, 'ui', 'monthPickerModel.ts')) as typeof import('../../../../mobile/src/ui/monthPickerModel');
const proof = require(path.join(SHOP, 'topup', 'proofModel.ts')) as typeof import('../../../../mobile/src/screens/distributor/topup/proofModel');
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
// The models take i18next's TFunction; this stand-in reads the same resources.
const t = tr as unknown as Parameters<typeof cardModel.cardLineText>[1];

const NBSP = ' ';
const together = (text: string) => text.replace(/ /g, NBSP);

// ---- Source reads (the TypeScript parser, as the other mobile specs) --------------------------------

function read(relative: string): string {
  return fs.readFileSync(path.join(MOBILE_SRC, relative), 'utf8');
}

function parse(relative: string): ts.SourceFile {
  const file = path.join(MOBILE_SRC, relative);
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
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

function attr(element: JsxTag, name: string): string | undefined {
  const property = element.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
  const init = property?.initializer;
  if (!init) return undefined;
  if (ts.isStringLiteral(init)) return init.text;
  return ts.isJsxExpression(init) ? init.expression?.getText() : undefined;
}

function byLabel(root: ts.Node, tag: string, key: string): JsxTag[] {
  return jsx(root, tag).filter((element) => attr(element, 'label')?.includes(`'${key}'`));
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

const words = (text: string) => text.replace(/\{\{\w+\}\}/g, '').split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length;

// ---- Fixtures --------------------------------------------------------------------------------------

const NOW = Date.UTC(2026, 11, 9, 11, 12); // 4:12 pm in Karachi
const AT = new Date(NOW).toISOString();

function view(overrides: Partial<ConfirmationView> = {}): ConfirmationView {
  return {
    orderId: 'order-1',
    orderShortCode: 'AG-0142',
    status: 'PENDING',
    response: null,
    comment: null,
    respondedAt: null,
    expiresAt: new Date(NOW + 3 * 60 * 60_000).toISOString(),
    reach: 'NOT_SENT',
    lastMessage: null,
    customer: { name: 'Sana', phoneDisplay: '0300 1234567', phoneValid: true },
    delivered: [{ size: '11.8 kg', count: 2, ordered: 3 }],
    takenBack: [],
    caseOpen: false,
    allowedActions: [],
    driverSends: { used: 0, limit: 5 },
    noAnswer: null,
    lastSend: null,
    sends: null,
    recipientOptions: [],
    defaultRecipientKey: null,
    answeredBy: null,
    replies: null,
    ...overrides,
  };
}

function send(overrides: Partial<ConfirmSendDto> = {}): ConfirmSendDto {
  return {
    at: AT,
    channel: 'WHATSAPP',
    state: 'SENT',
    reason: null,
    by: { role: 'DRIVER', name: 'Kashif' },
    to: { kind: 'MAIN', name: 'Sana', phoneDisplay: '0300 1234567' },
    oldLink: false,
    ...overrides,
  };
}

const MOBILE = { phone: '+923001234567' };
const LANDLINE = { phone: '042 3576 1234' };

/** The card's lines as words (the answered-by line as its words and caption). */
function lineWords(model: ReturnType<typeof cardModel.cardModel>): string[] {
  return model.lines.flatMap((line) => {
    if (line.kind === 'answeredBy') {
      const by = answeredBy.answeredByWords(line.line, t);
      return [by.text, by.via].filter((w): w is string => !!w);
    }
    return [cardModel.cardLineText(line, t, undefined, NOW)];
  });
}

function caseDto(overrides: Partial<CaseDto>): CaseDto {
  return {
    id: 'case-1',
    status: 'OPEN',
    kind: 'CUSTOMER_PROBLEM',
    order: { id: 'order-1', shortCode: 'AG-0142' },
    answer: 'NO',
    comment: 'Nothing came',
    takeBack: null,
    noAnswer: null,
    answeredBy: null,
    autoResolved: null,
    customerName: 'Sana',
    distributor: { id: 'dist-1', businessName: 'Ahmed Gas' },
    openedAt: AT,
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    allowedActions: [],
    ...overrides,
  };
}

function result(overrides: Partial<OrderVisitResultDto> = {}): OrderVisitResultDto {
  return { ordered: 3, given: 3, giveShort: null, expected: 3, taken: 3, takeBackShort: null, ...overrides };
}

// ===================================================================================================

describe('STR-015 Shop order detail shows "2 of 3 given" with its reason, and the take-back reason', () => {
  const summary = { takenTotal: 1, expected: 3 };

  it('STR-015 fewer given says why: the reason, the note in quotes for Other, or nothing', () => {
    const lines = (r: OrderVisitResultDto) => visitModel.visitReasonLines(r, { takenTotal: r.taken, expected: r.expected }, t);
    expect(lines(result({ given: 2, giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED', note: null }, expected: 2, taken: 2 })).given).toBe(
      "2 of 3 given · Customer didn't need them",
    );
    expect(lines(result({ given: 2, giveShort: { reasonCode: 'OTHER', note: 'Gate was locked' }, expected: 2, taken: 2 })).given).toBe(
      '2 of 3 given · “Gate was locked”',
    );
    expect(lines(result({ given: 2, expected: 2, taken: 2 })).given).toBe('2 of 3 given');
    // Everything given: no line (a short reason sent with a full give is ignored, U-19).
    expect(lines(result({ giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED', note: null } })).given).toBeNull();
    expect(visitModel.visitReasonLines(null, summary, t)).toEqual({ given: null, expected: '3 expected', officeLooking: false });
  });

  it('STR-015 a short take-back names its reason against the effective expected, and the open problem', () => {
    const hadNone = result({ taken: 1, takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE', note: null, problemOpen: true } });
    expect(visitModel.visitReasonLines(hadNone, summary, t)).toEqual({
      given: null,
      expected: '3 expected · Customer had none',
      officeLooking: true,
    });
    const kept = result({ taken: 1, takeBackShort: { reasonCode: 'CUSTOMER_KEPT', note: null, problemOpen: false } });
    expect(visitModel.visitReasonLines(kept, summary, t)).toMatchObject({ expected: '3 expected · Customer kept them', officeLooking: false });
    const other = result({ taken: 1, takeBackShort: { reasonCode: 'OTHER', note: 'Shop closed', problemOpen: false } });
    expect(visitModel.visitReasonLines(other, summary, t).expected).toBe('3 expected · “Shop closed”');
    // The sorted problem: the reason stays, "The office will look into it." goes.
    expect(visitModel.visitReasonLines({ ...hadNone, takeBackShort: { ...hadNone.takeBackShort!, problemOpen: false } }, summary, t).officeLooking).toBe(false);
    // Nothing short and the counts agree: no caption.
    expect(visitModel.visitReasonLines(result(), { takenTotal: 3, expected: 3 }, t).expected).toBeNull();
    expect(en.orders.detail.officeLooking).toBe('The office will look into it.');
  });

  it('STR-015 the visit reads the effective expected take-back from visitResult (lowered by the fulls not given)', () => {
    const order = {
      lines: [{ id: 'l1', sizeLabel: '11.8 kg', fullCount: 3, expectedReturnCount: 3 }],
      visit: { given: [{ shortCode: 'AG-C0001', cylinderTypeId: 's', sizeLabel: '11.8 kg' }, { shortCode: 'AG-C0002', cylinderTypeId: 's', sizeLabel: '11.8 kg' }], takenBack: [], unlabelled: [] },
      visitResult: result({ given: 2, expected: 2, taken: 0 }),
    } as unknown as Parameters<typeof visitModel.visitFromOrder>[0];
    expect(visitModel.visitFromOrder(order)?.expected).toBe(2);
    expect(visitModel.visitFromOrder({ ...order, visitResult: undefined } as typeof order)?.expected).toBe(3);
  });

  it('STR-015 Order detail renders the reason lines under Delivered and Taken back; the cost line is unchanged', () => {
    const source = read('screens/distributor/OrderDetailScreen.tsx');
    expect(source).toMatch(/visitReasonLines\(result, visit, t\)/);
    expect(source).toMatch(/reasons\.given/);
    expect(source).toMatch(/reasons\.expected/);
    expect(source).toMatch(/reasons\.officeLooking \? \(\s*<Text tone="warning"/);
    expect(source).toMatch(/t\('orders\.detail\.costPaid'/);
    // Nothing on the visit says "refund": the flat cost stays (owner rule 2).
    const section = findAll(parse('screens/distributor/OrderDetailScreen.tsx'), ts.isFunctionDeclaration).find((fn) => fn.name?.text === 'VisitSection');
    expect(section?.getText()).not.toMatch(/refund/i);
  });
});

describe('MSG-017 / CNF-044 The shop\'s answer card is view-only, in plain words', () => {
  it('MSG-017 waiting with nothing sent: "Not sent yet" and "Link open until …"; no send line, no button', () => {
    const model = cardModel.cardModel(view(), MOBILE);
    expect(model.chip).toEqual({ kind: 'answer', value: 'PENDING', at: null });
    expect(model.lines.map((line) => line.kind)).toEqual(['notSent', 'until']);
    expect(lineWords(model)).toEqual(['Not sent yet', 'Link open until 7:12 pm']);
  });

  it('MSG-017 the last send while waiting: WhatsApp, a text, a skipped or failed text, the office\'s copy', () => {
    const lineOf = (s: ConfirmSendDto) => lineWords(cardModel.cardModel(view({ lastSend: s }), MOBILE))[0];
    expect(lineOf(send())).toBe('WhatsApp to Sana · 4:12 pm');
    expect(lineOf(send({ channel: 'SMS', state: 'SENT', to: { kind: 'SECOND', name: 'Sana', phoneDisplay: '0321 7654321' } }))).toBe(
      "Text to Sana's second number · 4:12 pm",
    );
    expect(lineOf(send({ channel: 'SMS', state: 'NOT_SENT', reason: 'MOCK_PROVIDER', to: { kind: 'OTHER', name: 'Ali', phoneDisplay: '0301 2345678' } }))).toBe(
      'Text to Ali · other person not sent · texts are off',
    );
    expect(lineOf(send({ channel: 'SMS', state: 'NOT_SENT', reason: 'LOST' }))).toBe('Text to Sana not sent');
    expect(lineOf(send({ channel: 'SMS', state: 'FAILED', reason: 'INVALID_NUMBER' }))).toBe("Text to Sana didn't send · the number looks wrong");
    expect(lineOf(send({ channel: 'SMS', state: 'SENDING' }))).toBe('Sending text to Sana…');
    expect(lineOf(send({ channel: 'COPY', to: null, by: { role: 'OFFICE', name: 'Owner' } }))).toBe('Office copied the link · 4:12 pm');
    // A send logged before b1208 names only its number, kept on one line.
    expect(lineOf(send({ to: { kind: null, name: null, phoneDisplay: '0300 1234567' } }))).toBe(`WhatsApp to ${together('0300 1234567')} · 4:12 pm`);
  });

  it('MSG-017 "Finish without answer" with its problem open: "Not confirmed", the driver\'s line and the office line', () => {
    const model = cardModel.cardModel(
      view({ lastSend: send(), caseOpen: true, noAnswer: { at: AT, source: 'DRIVER', byName: 'Kashif' } }),
      MOBILE,
    );
    expect(model.chip).toEqual({ kind: 'answer', value: 'UNCONFIRMED', at: null });
    expect(lineWords(model)).toEqual([
      'WhatsApp to Sana · 4:12 pm',
      'Kashif finished without an answer',
      'The office will look into it.',
      'Link open until 7:12 pm',
    ]);
    // The chip's words (its red look is the foundation's status table, U-29).
    expect(en.stages.answer.UNCONFIRMED).toBe('Not confirmed');
  });

  it('MSG-017 an expired link: "No answer", or "Not confirmed" with "No answer, link expired"; never "Link open until"', () => {
    const expired = cardModel.cardModel(view({ status: 'EXPIRED' }), LANDLINE);
    expect(expired.chip).toEqual({ kind: 'answer', value: 'EXPIRED', at: null });
    expect(expired.lines).toEqual([]);
    const net = cardModel.cardModel(view({ status: 'EXPIRED', caseOpen: true, noAnswer: { at: AT, source: 'LINK_EXPIRED', byName: null } }), MOBILE);
    expect(net.chip.kind === 'answer' && net.chip.value).toBe('UNCONFIRMED');
    expect(lineWords(net)).toEqual(['No answer, link expired', 'The office will look into it.']);
    const tripEnd = cardModel.cardModel(view({ status: 'EXPIRED', noAnswer: { at: AT, source: 'TRIP_FINISHED', byName: null } }), MOBILE);
    expect(lineWords(tripEnd)).toEqual(['No answer when the trip ended']);
    expect(cardModel.cardModel(view({ status: 'CANCELLED' }), MOBILE)).toEqual({ chip: { kind: 'notNeeded' }, lines: [] });
  });

  it('MSG-017 an answer after "Finish without answer" keeps the no-answer line (U-30 line 5), after who answered and before the office line', () => {
    const late = cardModel.cardModel(
      view({
        status: 'ANSWERED',
        response: 'PARTLY',
        respondedAt: AT,
        caseOpen: true,
        lastSend: send(),
        noAnswer: { at: AT, source: 'DRIVER', byName: 'Kashif' },
        answeredBy: { kind: 'SECOND', name: null, phoneE164: '+923217654321', source: 'LINK_SMS' },
      }),
      LANDLINE,
    );
    expect(late.chip).toEqual({ kind: 'answer', value: 'PARTLY', at: AT });
    // No last send once answered (line 4), no link line and no "Fix it" (lines 7 and 8 need an open link).
    expect(late.lines.map((line) => line.kind)).toEqual(['answeredBy', 'noAnswer', 'officeLooking']);
    expect(lineWords(late)).toEqual([
      `Second number · ${together('0321 7654321')}`,
      'Text link',
      'Kashif finished without an answer',
      'The office will look into it.',
    ]);
    // The customer's own "All received" closed the problem by itself (U-17): the record stays, the office line goes.
    const closed = cardModel.cardModel(
      view({ status: 'ANSWERED', response: 'YES', respondedAt: AT, noAnswer: { at: AT, source: 'TRIP_FINISHED', byName: null } }),
      MOBILE,
    );
    expect(lineWords(closed)).toEqual(['No answer when the trip ended']);
  });

  it('CNF-044 a "Not received" answer: the chip with its time, the note in quotes, and "The office will look into it."', () => {
    const model = cardModel.cardModel(
      view({ status: 'ANSWERED', response: 'NO', respondedAt: AT, comment: ' Nothing came ', caseOpen: true, lastSend: send(), answeredBy: { kind: null, name: null, phoneE164: null, source: 'LINK' } }),
      LANDLINE,
    );
    expect(model.chip).toEqual({ kind: 'answer', value: 'NO', at: AT });
    // The order's own link names nobody and has no caption; no send line, no link line, no "Fix it" once answered.
    expect(lineWords(model)).toEqual(['“Nothing came”', 'The office will look into it.']);
  });

  it('CNF-044 who answered and how it came, for every kind and source (U-30 line 2)', () => {
    const answered = (by: ConfirmationView['answeredBy']) => answeredBy.answeredByLineOf(view({ status: 'ANSWERED', response: 'YES', answeredBy: by }));
    const wordsOf = (by: ConfirmationView['answeredBy']) => {
      const line = answered(by);
      return line ? answeredBy.answeredByWords(line, t) : null;
    };
    expect(wordsOf({ kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'LINK_SHARED' })).toEqual({
      text: `Customer's number · ${together('0300 1234567')}`,
      tone: 'secondary',
      icon: 'customer',
      via: 'WhatsApp link',
    });
    expect(wordsOf({ kind: 'SECOND', name: null, phoneE164: '+923217654321', source: 'LINK_SMS' })).toMatchObject({
      text: `Second number · ${together('0321 7654321')}`,
      via: 'Text link',
    });
    expect(wordsOf({ kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'SMS_REPLY' })).toEqual({
      text: `Confirmed by other person: Ali, ${together('0301 2345678')}`,
      tone: 'warning',
      icon: 'warn',
      via: 'By text reply',
    });
    // The order's own link: nothing; an unaddressed text reply: the caption alone.
    expect(answered({ kind: null, name: null, phoneE164: null, source: 'LINK' })).toBeNull();
    expect(wordsOf({ kind: null, name: null, phoneE164: null, source: 'SMS_REPLY' })).toMatchObject({ text: null, via: 'By text reply' });
    // Before an answer there is no such line.
    expect(answeredBy.answeredByLineOf(view({ answeredBy: { kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'LINK' } }))).toBeNull();
  });

  it('MSG-017 line 8: "Customer\'s number looks wrong." + "Fix it" only while the link is open and the number isn\'t a mobile', () => {
    const open = cardModel.cardModel(view(), LANDLINE);
    expect(open.lines.map((line) => line.kind)).toEqual(['notSent', 'until', 'numberWrong']);
    expect(lineWords(open)[2]).toBe("Customer's number looks wrong.");
    expect(en.confirm.card.fixNumber).toBe('Fix it');
    expect(cardModel.cardModel(view(), MOBILE).lines.some((line) => line.kind === 'numberWrong')).toBe(false);
    expect(cardModel.cardModel(view({ status: 'EXPIRED' }), LANDLINE).lines.some((line) => line.kind === 'numberWrong')).toBe(false);
    expect(cardModel.cardModel(view(), { phone: null }).lines.some((line) => line.kind === 'numberWrong')).toBe(true);
  });

  it('MSG-017 "Fix it" opens Edit customer for that customer: navigation only, never a send', () => {
    const source = parse('screens/distributor/confirm/CustomerAnswer.tsx');
    const text = source.getFullText();
    expect(text).toMatch(/navigation\.navigate\('EditCustomer', \{ clientId \}\)/);
    const fix = findAll(source, (node): node is JsxTag => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && attr(node, 'testID') === 'confirm.fixNumber');
    expect(fix).toHaveLength(1);
    expect(attr(fix[0], 'onPress')).toBe('onFixNumber');
    // The hook keeps its shape with no footer and no sheet; the card renders cardModel's lines.
    expect(text).toMatch(/return \{ view, card, footer: null, overlays: null \};/);
    expect(text).toMatch(/cardModel\(view, \{ phone: clientPhone \}\)/);
    expect(jsx(source, 'Button')).toHaveLength(0);
    expect(jsx(source, 'PickerSheet')).toHaveLength(0);
    expect(jsx(source, 'ConfirmSheet')).toHaveLength(0);
  });

  it('MSG-017 the shop\'s confirm/* imports no share, send or new-link call, and the shop\'s API has none', () => {
    const folder = path.join(SHOP, 'confirm');
    const files = fs.readdirSync(folder).filter((name) => /\.tsx?$/.test(name));
    expect(files.sort()).toEqual(['AnsweredByLine.tsx', 'CustomerAnswer.tsx', 'answeredBy.ts', 'cardModel.ts']);
    for (const name of files) {
      const text = fs.readFileSync(path.join(folder, name), 'utf8');
      expect(text).not.toMatch(/shareConfirmation|makeNewConfirmationLink|sendConfirmation|newLinkStore|useIdempotencyKey/);
      expect(text).not.toMatch(/\bLinking\b|\bClipboard\b|\bShare\b\.share/);
    }
    const api = read('screens/distributor/shared/api.ts');
    expect(api).not.toMatch(/confirmation\/(share|new-link|send|no-answer|recipients)/);
    expect(api).toMatch(/fetchConfirmation/);
    // The old store is gone with its use.
    expect(fs.existsSync(path.join(folder, 'newLinkStore.ts'))).toBe(false);
    expect(read('screens/distributor/EditCustomerScreen.tsx')).not.toMatch(/newLinkStore|confirmationNeedsNewLink/);
  });

  it('MSG-017 the order row\'s answer chip follows deriveAnswerChip ("Not confirmed"); a short give adds "2 of 3 given"', () => {
    const chip = (confirmation: unknown) => cardModel.answerChipOf({ confirmation } as Parameters<typeof cardModel.answerChipOf>[0]);
    expect(chip({ status: 'PENDING', response: null, caseOpen: true, noAnswer: true })).toBe('UNCONFIRMED');
    expect(chip({ status: 'ANSWERED', response: 'PARTLY', caseOpen: true })).toBe('PARTLY');
    expect(chip({ status: 'EXPIRED', response: null, caseOpen: false })).toBe('EXPIRED');
    expect(chip({ status: 'CANCELLED', response: null, caseOpen: false })).toBeNull();
    expect(chip(null)).toBeNull();
    const row = read('screens/distributor/shared/OrderRow.tsx');
    expect(row).toMatch(/from '\.\.\/confirm\/cardModel'/);
    expect(row).toMatch(/t\('orders\.list\.givenOf', short\)/);
    expect(row.indexOf('shortLabel ? <StatusChip')).toBeLessThan(row.indexOf('answer ? <StatusChip'));
    expect(tr('orders.list.givenOf', { given: 2, ordered: 3 })).toBe('2 of 3 given');
  });
});

describe('CAS-020 The shop\'s problem list shows every kind with its own words', () => {
  it('CAS-020 a customer\'s answer as before; a row from an older server (no kind) reads the same', () => {
    expect(caseRows.caseRowOf(caseDto({}), t)).toEqual({
      title: 'Sana',
      subtitle: 'AG-0142 · “Nothing came”',
      chip: { kind: 'answer', value: 'NO' },
      other: null,
    });
    expect(caseRows.caseRowOf(caseDto({ kind: undefined, comment: null }), t)).toMatchObject({ subtitle: 'AG-0142', chip: { kind: 'answer', value: 'NO' } });
  });

  it('CAS-020 "Customer had none": "AG-0142 · Took back 1 of 3" with the amber chip', () => {
    const row = caseRows.caseRowOf(
      caseDto({ kind: 'CUSTOMER_HAD_NONE', answer: null, comment: null, takeBack: { expected: 3, taken: 1, driverName: 'Kashif' } }),
      t,
    );
    expect(row).toMatchObject({ subtitle: 'AG-0142 · Took back 1 of 3', chip: { kind: 'problem', value: 'CUSTOMER_HAD_NONE' } });
    expect(en.stages.problem.CUSTOMER_HAD_NONE).toBe('Customer had none');
  });

  it('CAS-020 no answer, by how it closed: "Finished without answer", "No answer by trip end", "No answer, link expired"', () => {
    const subtitle = (source: 'DRIVER' | 'TRIP_FINISHED' | 'LINK_EXPIRED') =>
      caseRows.caseRowOf(caseDto({ kind: 'CUSTOMER_NO_ANSWER', answer: null, comment: null, noAnswer: { source, driverName: 'Kashif' } }), t);
    expect(subtitle('DRIVER')).toMatchObject({ subtitle: 'AG-0142 · Finished without answer', chip: { kind: 'problem', value: 'CUSTOMER_NO_ANSWER' } });
    expect(subtitle('TRIP_FINISHED').subtitle).toBe('AG-0142 · No answer by trip end');
    expect(subtitle('LINK_EXPIRED').subtitle).toBe('AG-0142 · No answer, link expired');
    expect(en.stages.problem.CUSTOMER_NO_ANSWER).toBe('Not confirmed');
  });

  it('CAS-020 an answer from another person adds "Other person: Ali"; an unknown kind or source is "Updating…"', () => {
    const other = { kind: 'OTHER' as const, name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SMS' as const };
    expect(caseRows.caseRowOf(caseDto({ answeredBy: other }), t).other).toBe('Other person: Ali');
    expect(caseRows.caseRowOf(caseDto({ kind: 'CUSTOMER_NO_ANSWER', answer: 'NO', noAnswer: { source: 'DRIVER', driverName: null }, answeredBy: other }), t).other).toBe(
      'Other person: Ali',
    );
    expect(caseRows.caseRowOf(caseDto({ kind: 'SOMETHING_NEW' as never }), t)).toMatchObject({ subtitle: 'AG-0142', chip: { kind: 'unknown' } });
    expect(caseRows.caseRowOf(caseDto({ kind: 'CUSTOMER_NO_ANSWER', noAnswer: { source: 'LATER' as never, driverName: null } }), t).chip).toEqual({ kind: 'unknown' });
    expect(en.stages.unknown).toBe('Updating…');
  });

  it('CAS-020 the shop asks GET /alerts/mine?type=CASES, always (no longer behind the confirmation switch)', () => {
    expect(read('screens/distributor/shared/api.ts')).toMatch(/api\.get<Page<CaseDto>>\('\/alerts\/mine', \{ params: \{ type: 'CASES' \} \}\)/);
    const home = read('screens/distributor/HomeScreen.tsx');
    expect(home).toMatch(/useQuery<Page<CaseDto>, ApiError>\(\{ queryKey: qk\.cases\.mine, queryFn: fetchMyCases \}\)/);
    expect(home).not.toMatch(/confirmationsOn/);
    expect(home).toMatch(/openCases\.length === 1\s*\? navigation\.navigate\('OrderDetail', \{ orderId: openCases\[0\]\.order\.id \}\)\s*: navigation\.navigate\('Cases'\)/);
    expect(read('screens/distributor/CasesScreen.tsx')).toMatch(/caseRowOf\(item, t\)/);
  });
});

describe('CUS-019 Shop app: second number in Add and Edit customer, edit from Customers, the Other people list', () => {
  it('CUS-019 the second number: optional, a mobile, not the main one', () => {
    const main = '+923001234567';
    expect(customerModel.checkSecondPhone('', main)).toEqual({ e164: null, problem: null });
    expect(customerModel.checkSecondPhone('321 7654321', main)).toEqual({ e164: '+923217654321', problem: null });
    expect(customerModel.checkSecondPhone('42 3576', main)).toEqual({ e164: null, problem: 'INVALID_PHONE' });
    expect(customerModel.checkSecondPhone('300 1234567', main)).toEqual({ e164: main, problem: 'SAME_AS_MAIN' });
    expect(en.validation.SAME_AS_MAIN).toBe('Use a number different from the main one.');
  });

  it('CUS-019 Edit customer sends only a changed second number; emptied, it is removed (null)', () => {
    const main = '+923001234567';
    expect(customerModel.secondPhoneChange('+923217654321', '321 7654321', main)).toEqual({ value: undefined, problem: null });
    expect(customerModel.secondPhoneChange('+923217654321', '', main)).toEqual({ value: null, problem: null });
    expect(customerModel.secondPhoneChange(null, '', main)).toEqual({ value: undefined, problem: null });
    expect(customerModel.secondPhoneChange(null, '333 1112223', main)).toEqual({ value: '+923331112223', problem: null });
    expect(customerModel.secondPhoneChange(null, '300 1234567', main)).toEqual({ value: undefined, problem: 'SAME_AS_MAIN' });
    // A staff number is refused by the server and shows under the second field.
    expect(customerModel.isSecondPhoneRefusal({ code: 'CLIENT_PHONE_IS_STAFF', details: { field: 'secondPhone' } })).toBe(true);
    expect(customerModel.isSecondPhoneRefusal({ code: 'CLIENT_PHONE_IS_STAFF', details: { field: 'phone' } })).toBe(false);
    expect(customerModel.isSecondPhoneRefusal({ code: 'CLIENT_PHONE_INVALID', details: {} })).toBe(false);
  });

  it('CUS-019 the Other people rows: the number, who added them, the last answer or "Staff number"', () => {
    const contact = {
      phoneE164: '+923012345678',
      addedBy: { id: 'u1', name: 'Kashif' },
      staff: false,
      lastAnswer: { answer: 'YES' as const, at: AT, orderShortCode: 'AG-0142' },
    };
    expect(customerModel.contactLine(contact, t)).toBe(`${together('0301 2345678')} · Added by Kashif`);
    expect(customerModel.contactLine({ ...contact, addedBy: null }, t)).toBe(together('0301 2345678'));
    expect(customerModel.contactChip(contact)).toEqual({ kind: 'answer', value: 'YES' });
    expect(customerModel.contactChip({ ...contact, staff: true })).toEqual({ kind: 'staff' });
    expect(customerModel.contactChip({ ...contact, lastAnswer: null })).toBeNull();
    expect(en.customers.others).toMatchObject({ title: 'Other people', staff: 'Staff number', removed: '{{name}} removed' });
  });

  it('CUS-019 the customer search finds the second number too', () => {
    const client = { id: 'c1', name: 'Sana', phone: '+923001234567', secondPhone: '+923217654321', area: null, notes: null, addresses: [] };
    expect(format.matchesCustomer(client, '7654321')).toBe(true);
    expect(format.matchesCustomer(client, '0321')).toBe(true);
    expect(format.matchesCustomer({ ...client, secondPhone: null }, '7654321')).toBe(false);
  });

  it('CUS-019 Add customer: "Second number" inside "+ Add more", checked on Next, sent only when filled', () => {
    const source = parse('screens/distributor/AddCustomerScreen.tsx');
    const fields = jsx(source, 'PhoneField').filter((field) => attr(field, 'label')?.includes("'customers.second.label'"));
    expect(fields).toHaveLength(1);
    let parent: ts.Node | undefined = fields[0].parent;
    const around: string[] = [];
    while (parent) {
      if (ts.isJsxElement(parent)) around.push(parent.openingElement.tagName.getText());
      parent = parent.parent;
    }
    expect(around).toContain('AddMore');
    const text = source.getFullText();
    expect(text).toMatch(/'secondPhone'\]/);
    expect(text).toMatch(/secondCheck\.e164 && !secondCheck\.problem \? \{ secondPhone: secondCheck\.e164 \} : \{\}/);
    expect(text).toMatch(/if \(secondCheck\.problem\) setSecondError/);
  });

  it('CUS-019 Customers: an edit button (Edit customer) before the call button; the row tap still starts New order', () => {
    const list = parse('screens/distributor/shared/CustomerList.tsx');
    const trailing = list.getFullText();
    expect(trailing.indexOf('<RowIconButton icon="edit"')).toBeGreaterThan(-1);
    expect(trailing.indexOf('<RowIconButton icon="edit"')).toBeLessThan(trailing.indexOf('<CallButton phone={client.phone}'));
    expect(trailing).toMatch(/name: 'edit', label: editLabel/);
    const screen = read('screens/distributor/CustomersScreen.tsx');
    expect(screen).toMatch(/onEdit=\{\(client\) => navigation\.navigate\('EditCustomer', \{ clientId: client\.id \}\)\}/);
    expect(screen).toMatch(/navigation\.navigate\('NewOrder', \{ clientId: client\.id, addressId: address\.id, pickedAt: Date\.now\(\) \}\)/);
    expect(read('navigation/DistributorStack.tsx')).toMatch(/EditCustomer: \{ clientId: string \};/);
  });

  it('CUS-019 Edit customer: the second number, "Other people" with × remove, one main button', () => {
    const source = parse('screens/distributor/EditCustomerScreen.tsx');
    const text = source.getFullText();
    expect(byLabel(source, 'AddMore', 'customers.second.add')).toHaveLength(1);
    expect(text).toMatch(/useClientContacts\(clientId\)/);
    expect(text).toMatch(/removeClientContact\(clientId, contact\.id\)/);
    expect(text).toMatch(/t\('customers\.others\.removed', \{ name: contact\.name \}\)/);
    expect(text).toMatch(/if \(contacts\.data\.length === 0\) return null;/);
    expect(byLabel(source, 'Button', 'customers.edit.save')).toHaveLength(1);
    expect(jsx(source, 'Button')).toHaveLength(1);
  });
});

describe('CYL-009 Shop app Cylinders and Add cylinders', () => {
  const ALP = { id: 'maker-alp', shortName: 'ALP' };
  const batch = { makerId: ALP.id, cylinderTypeId: 'size-11', testDate: '2025-12', state: 'FULL' as const };

  function stamped(overrides: Partial<StampedCylinderDto> = {}, alreadyRegistered = false): StampedCylinderDto & { alreadyRegistered: boolean } {
    return {
      id: 'cyl-1',
      label: 'ALP 240225',
      cylinderTypeId: 'size-11',
      sizeLabel: '11.8 kg',
      state: 'FULL',
      stamps: { maker: { id: ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' }, serial: '240225', testDate: '2025-12', tareKg: 13.5, needsStamps: false, oldLabel: null },
      ...overrides,
      alreadyRegistered,
    };
  }

  const run = (events: Parameters<typeof cylinders.addCylindersReducer>[1][], from = cylinders.initialAddState) =>
    events.reduce(cylinders.addCylindersReducer, from);
  const readQr = (text: string) => ({ type: 'read' as const, text, entryMethod: 'QR' as const, maker: ALP });

  it('CYL-009 a QR read opens the card; Save with a T.W adds it: green strip, "Added 1", the row on top', () => {
    let state = run([readQr(' 240225 ')]);
    expect(state.card).toMatchObject({ mode: 'new', raw: '240225', serial: '240225', norm: '240225', entryMethod: 'QR', tare: '' });
    state = run([{ type: 'tare', text: '13.5' }, { type: 'saveStart' }], state);
    expect(state.saving).toBe(true);
    // A second tap while it saves is ignored.
    expect(cylinders.addCylindersReducer(state, { type: 'saveStart' })).toBe(state);
    expect(cylinders.registerBodyOf(batch, state.card as never)).toEqual({
      makerId: ALP.id,
      cylinderTypeId: 'size-11',
      testDate: '2025-12',
      state: 'FULL',
      cylinders: [{ serial: '240225', tareKg: 13.5, entryMethod: 'QR' }],
    });
    state = run([{ type: 'registered', item: stamped() }], state);
    expect(state).toMatchObject({ card: null, saving: false, strip: { kind: 'added', label: 'ALP 240225', sizeLabel: '11.8 kg' }, feedback: 'recorded' });
    expect(state.added).toHaveLength(1);
    expect(cylinders.stripText(state.strip as never, t)).toBe('ALP 240225 · 11.8 kg added');
    expect(cylinders.addedRowText(state.added[0], t)).toBe('ALP 240225 · T.W 13.5 kg');
    expect(tr('cylinders.scan.count', { count: state.added.length })).toBe('Added 1');
  });

  it('CYL-009 a QR that isn\'t a serial is red and opens "Type serial"; a typed one says so under its field; a duplicate is "Already added"', () => {
    let state = run([readQr('https://example.com/x')]);
    expect(state).toMatchObject({ card: null, strip: { kind: 'notSerial' }, typed: { open: true }, feedback: 'refused' });
    expect(cylinders.stripText(state.strip as never, t)).toBe("This QR isn't a serial. Type the S.NO.");
    state = run([{ type: 'typedText', text: '!!' }, { type: 'read', text: '!!', entryMethod: 'TYPED', maker: ALP }], state);
    expect(state.typed.error).toBe('INVALID_SERIAL');
    expect(state.card).toBeNull();
    // Already in "Added now" (same maker and serial): grey, and the camera goes on.
    const added = run([readQr('240225'), { type: 'tare', text: '13.5' }, { type: 'saveStart' }, { type: 'registered', item: stamped() }]);
    const again = run([{ type: 'read', text: 'S.NO: 240225', entryMethod: 'TYPED', maker: ALP }], added);
    expect(again).toMatchObject({ card: null, strip: { kind: 'already', label: 'ALP 240225', cylinderId: null } });
    expect(cylinders.stripText(again.strip as never, t)).toBe('Already added · ALP 240225');
  });

  it('CYL-009 no answer keeps the card ("Not sent. Tap again."); the retry answered "already" counts as added, once', () => {
    let state = run([readQr('240226'), { type: 'tare', text: '13.6' }, { type: 'saveStart' }, { type: 'failed', failure: { code: 'NETWORK_OFFLINE', details: {}, network: true } }]);
    expect(state.card).toMatchObject({ mode: 'new', sent: true, tare: '13.6' });
    expect(state.failure).toMatchObject({ network: true });
    state = run([{ type: 'saveStart' }, { type: 'registered', item: stamped({ id: 'cyl-2', label: 'ALP 240226' }, true) }], state);
    expect(state.strip).toEqual({ kind: 'added', label: 'ALP 240226', sizeLabel: '11.8 kg' });
    expect(state.added.map((row) => row.id)).toEqual(['cyl-2']);
    // A fresh card answered "already" (its own first save wasn't this one) is grey, not added.
    const fresh = run([readQr('240227'), { type: 'tare', text: '13.6' }, { type: 'saveStart' }, { type: 'registered', item: stamped({ id: 'cyl-3', label: 'ALP 240227' }, true) }]);
    expect(fresh).toMatchObject({ strip: { kind: 'already', label: 'ALP 240227' }, added: [] });
  });

  it('CYL-009 the answers of CYLINDER_ALREADY_REGISTERED: Fix for mine, Call office for another shop\'s, Add stamps for an old label', () => {
    const conflict = (item: Record<string, unknown>) => ({
      type: 'failed' as const,
      failure: { code: 'CYLINDER_ALREADY_REGISTERED', details: { label: item.label, items: [{ index: 0, serial: '240225', ...item }] }, network: false },
    });
    const opened = run([readQr('240225'), { type: 'tare', text: '13.5' }, { type: 'saveStart' }]);
    expect(run([conflict({ label: 'ALP 240225', mine: true, needsStamps: false, cylinderId: 'cyl-9' })], opened).strip).toEqual({
      kind: 'already',
      label: 'ALP 240225',
      cylinderId: 'cyl-9',
    });
    const other = run([conflict({ label: 'ALP 240225', mine: false, needsStamps: false })], opened);
    expect(other).toMatchObject({ card: null, strip: { kind: 'otherShop' }, feedback: 'refused' });
    expect(cylinders.stripText(other.strip as never, t)).toBe("Another shop's cylinder. Call office.");
    // An old label of this shop: the card turns into "Old label", keeping the T.W typed so far.
    const old = run([conflict({ label: 'AG-C0042', mine: true, needsStamps: true, cylinderId: 'cyl-42' })], opened);
    expect(old.card).toEqual({ mode: 'oldLabel', cylinderId: 'cyl-42', oldLabel: 'AG-C0042', serialText: '', tare: '13.5', testDate: null });
    expect(cylinders.cardProblems(old.card!)).toEqual({ serial: 'INVALID_SERIAL', tare: null });
    const typed = run([{ type: 'serialText', text: '240300' }], old);
    expect(cylinders.stampsBodyOf(batch, typed.card as never)).toEqual({ makerId: ALP.id, serial: '240300', testDate: '2025-12', tareKg: 13.5 });
    const done = run([{ type: 'saveStart' }, { type: 'stamped', item: stamped({ id: 'cyl-42', label: 'ALP 240300' }) }], typed);
    expect(done).toMatchObject({ card: null, strip: { kind: 'stampsAdded', label: 'ALP 240300' }, added: [] });
    expect(cylinders.stripText(done.strip as never, t)).toBe('ALP 240300 · stamps added');
  });

  it('CYL-009 an archived maker is red with Change; a field refusal shows under its field; T.W like 13.5 only', () => {
    const opened = run([readQr('240225'), { type: 'tare', text: '13.5' }, { type: 'saveStart' }]);
    expect(
      run([{ type: 'failed', failure: { code: 'CYLINDER_MAKER_ARCHIVED', details: { name: 'Alpha Cylinders' }, network: false } }], opened).strip,
    ).toEqual({ kind: 'refused', code: 'CYLINDER_MAKER_ARCHIVED', details: { name: 'Alpha Cylinders' }, change: true });
    const field = run(
      [{ type: 'failed', failure: { code: 'VALIDATION_FAILED', details: { fields: [{ path: 'cylinders.0.tareKg', code: 'INVALID_TARE' }] }, network: false } }],
      opened,
    );
    expect(field).toMatchObject({ fields: { tare: 'INVALID_TARE', serial: null }, failure: null, card: { mode: 'new' } });
    expect(cylinders.cardProblems({ ...(opened.card as object), tare: '13.25' } as never).tare).toBe('INVALID_TARE');
    expect(cylinders.cardProblems({ ...(opened.card as object), tare: '13,5' } as never).tare).toBeNull();
    expect(en.validation.INVALID_TARE).toBe('Type the T.W tare weight, like 13.5.');
    // "Different test date?": this one's own T.D is sent only when it differs.
    const own = run([{ type: 'cardDate', testDate: '2026-01' }], run([readQr('240225'), { type: 'tare', text: '13.5' }]));
    expect(cylinders.registerBodyOf(batch, own.card as never).cylinders[0]).toEqual({ serial: '240225', tareKg: 13.5, testDate: '2026-01', entryMethod: 'QR' });
    expect(tr('cylinders.scan.thisDate', { testDate: '01.26' })).toBe('T.D 01.26 for this one');
    // Leaving asks only while a card is open; "Scan again" drops it.
    expect(cylinders.needsLeaveConfirm(own)).toBe(true);
    expect(cylinders.needsLeaveConfirm(run([{ type: 'scanAgain' }], own))).toBe(false);
  });

  it('CYL-009 a fixed row updates "Added now"; the Fix sheet is prefilled and needs all five stamps', () => {
    const state = run([readQr('240225'), { type: 'tare', text: '13.5' }, { type: 'saveStart' }, { type: 'registered', item: stamped() }]);
    const fixed = run([{ type: 'fixed', item: stamped({ label: 'ALP 240252', stamps: { ...stamped().stamps, serial: '240252', tareKg: 13.8 } }) }], state);
    expect(fixed.added[0]).toMatchObject({ label: 'ALP 240252', norm: '240252', tareKg: 13.8 });
    const values = cylinders.fixValuesOfRow(fixed.added[0]);
    expect(values).toEqual({ makerId: ALP.id, cylinderTypeId: 'size-11', testDate: '2025-12', serial: '240252', tare: '13.8' });
    expect(cylinders.fixProblems(values)).toEqual({});
    expect(cylinders.fixProblems({ ...values, makerId: null, tare: '' })).toEqual({ maker: 'REQUIRED', tare: 'INVALID_TARE' });
    expect(cylinders.fixBodyOf(values, 'size-11')).toEqual({ makerId: ALP.id, serial: '240252', testDate: '2025-12', tareKg: 13.8 });
    expect(cylinders.fixBodyOf({ ...values, cylinderTypeId: 'size-15' }, 'size-11')).toMatchObject({ cylinderTypeId: 'size-15' });
    expect(tr('cylinders.fix.title', { label: 'ALP 240252' })).toBe('Fix ALP 240252');
  });

  it('CYL-009 the month sheet: this year and the 11 before, newest first; "Older"; Done once both are picked', () => {
    const now = new Date(Date.UTC(2026, 11, 31, 20, 0)); // already 1 Jan 2027 in Karachi
    expect(months.karachiYear(now)).toBe(2027);
    const years = months.yearChoices(now, 1);
    expect(years).toHaveLength(12);
    expect(years[0]).toBe(2027);
    expect(years[11]).toBe(2016);
    expect(months.yearChoices(now, 2)).toHaveLength(24);
    expect(months.hasOlderYears(now, 1)).toBe(true);
    expect(months.pagesFor(2010, now)).toBe(2);
    expect(months.pagesFor(null, now)).toBe(1);
    expect(months.monthPickOf('2025-12')).toEqual({ year: 2025, month: 12 });
    expect(months.monthPickOf('2025-13')).toEqual({ year: null, month: null });
    expect(months.testMonthOf({ year: 2025, month: null })).toBeNull();
    expect(months.testMonthOf({ year: 2025, month: 3 })).toBe('2025-03');
    expect(months.monthPreview({ year: 2025, month: 12 })).toBe('12.25');
    expect(months.MONTH_NUMBERS.map((month) => tr(`cylinders.testDate.months.m${month}`))).toEqual([
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
    ]);
  });

  it('CYL-009 "Same as last time" fills only what still exists; "Start scanning" says the first block missing', () => {
    const last = cylinders.parseLastBatch(JSON.stringify(batch));
    expect(last).toEqual(batch);
    expect(cylinders.parseLastBatch('{"makerId":1}')).toBeNull();
    expect(cylinders.parseLastBatch('not json')).toBeNull();
    expect(cylinders.applyLastBatch(last, [{ id: ALP.id }], [{ id: 'size-11' }], new Date(NOW))).toEqual(batch);
    expect(cylinders.applyLastBatch(last, [], [{ id: 'size-11' }], new Date(NOW))).toEqual({ ...batch, makerId: null });
    expect(cylinders.applyLastBatch(null, [], [], new Date(NOW))).toBeNull();
    const draft = { makerId: null, cylinderTypeId: null, testDate: null, state: 'FULL' as const };
    expect(cylinders.firstMissing(draft)).toBe('maker');
    expect(cylinders.firstMissing({ ...draft, makerId: 'm' })).toBe('size');
    expect(cylinders.firstMissing({ ...draft, makerId: 'm', cylinderTypeId: 's' })).toBe('testDate');
    expect(cylinders.batchOf({ ...batch })).toEqual(batch);
    expect(en.cylinders.batch.need).toEqual({ maker: 'Pick the maker.', size: 'Pick the size.', testDate: 'Pick the test date.' });
    // At most 6 maker chips; with more, 5 and "More makers", the picked one always among them.
    const makers = Array.from({ length: 8 }, (_, index) => ({ id: `m${index}`, name: `Maker ${index}`, shortName: `MK${index}`, isActive: true }));
    expect(cylinders.makerChips(makers.slice(0, 6), null)).toEqual({ chips: makers.slice(0, 6), more: false });
    const many = cylinders.makerChips(makers, 'm7');
    expect(many.more).toBe(true);
    expect(many.chips.map((maker) => maker.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm7']);
  });

  it('CYL-009 the stock lines: one per size, zero counts left out, and the old labels', () => {
    const size = (sizeLabel: string, byState: Record<string, number>) => ({
      cylinderTypeId: sizeLabel,
      sizeLabel,
      total: Object.values(byState).reduce((a, b) => a + b, 0),
      byState: { FULL: 0, EMPTY: 0, FAULTY: 0, LOST: 0, PART_FILLED: 0, ...byState },
    });
    const stock = { total: 19, sizes: [size('11.8 kg', { FULL: 12, EMPTY: 3 }), size('15 kg', { PART_FILLED: 1, FAULTY: 2, LOST: 1 }), size('45.4 kg', {})], needsStamps: 12 };
    expect(cylinders.stockLines(stock as never, t)).toEqual([
      { key: '11.8 kg', text: '11.8 kg · 12 full · 3 empty' },
      { key: '15 kg', text: '15 kg · 1 part-filled · 2 damaged · 1 lost' },
    ]);
    expect(tr('cylinders.oldLabels', { count: 12 })).toBe('12 with old labels');
    expect(en.cylinders.oldLabelsHint).toBe('Scan them to add stamps.');
  });

  it('CYL-009 the screens: the Cylinders tile after Refills (now the fuel icon), Add cylinders only while shops may, the QrReader camera', () => {
    const home = parse('screens/distributor/HomeScreen.tsx');
    const tiles = jsx(home, 'HomeTile').map((tile) => `${tile.attributes.properties.map((p) => p.getText()).join(' ')}`);
    const refills = tiles.findIndex((tile) => tile.includes("'home.tiles.refills'"));
    const tile = tiles.findIndex((tile) => tile.includes("'home.tiles.cylinders'"));
    expect(refills).toBeGreaterThan(-1);
    expect(tile).toBe(refills + 1);
    expect(tiles[refills]).toContain('icon="fuel"');
    expect(tiles[tile]).toContain('icon="cylinder"');
    expect(tiles[tile]).toContain("navigation.navigate('Cylinders')");

    const s21 = parse('screens/distributor/cylinders/CylindersScreen.tsx');
    const add = byLabel(s21, 'Button', 'cylinders.add');
    expect(add).toHaveLength(1);
    expect(conditionsAround(add[0])).toContain('canAdd');
    expect(s21.getFullText()).toMatch(/const canAdd = config\.features\.addCylinders;/);

    const stack = read('navigation/DistributorStack.tsx');
    expect(stack).toMatch(/AddCylindersScan: \{ makerId: string; cylinderTypeId: string; testDate: string; state: 'FULL' \| 'EMPTY' \};/);
    for (const route of ['Cylinders', 'AddCylinders', 'AddCylindersScan']) expect(stack).toContain(`name="${route}"`);

    const scan = parse('screens/distributor/cylinders/AddCylindersScanScreen.tsx');
    const reader = jsx(scan, 'QrReader');
    expect(reader).toHaveLength(1);
    expect(attr(reader[0], 'onRead')).toBe('onRead');
    expect(attr(reader[0], 'active')).toBe('cameraOn');
    expect(scan.getFullText()).toMatch(/const cameraOn = allowed && focused && appActive && !cameraFailed && sheet === null && !card;/);
    // One main button: Save (or Add stamps) while a card is open, else Done.
    expect(byLabel(scan, 'Button', 'cylinders.scan.done')).toHaveLength(1);
    expect(read('ui/index.ts')).toMatch(/export \{ MonthPickerSheet, type MonthPickerSheetProps \} from '\.\/MonthPickerSheet';/);
  });

  it('CYL-009 Receive sends the maker picked on "Which maker?" with the read', () => {
    expect(read('screens/distributor/receive/ReceiveScanScreen.tsx')).toMatch(/\.\.\.\(read\.makerId \? \{ makerId: read\.makerId \} : \{\}\)/);
    expect(read('screens/distributor/shared/api.ts')).toMatch(/makerId\?: string;/);
  });
});

describe('TOP-036 Shop app: send without a screenshot, then add it from the status screen', () => {
  const payment = (overrides: Partial<PaymentDto>): PaymentDto =>
    ({ id: 'p1', stage: 'BEING_CHECKED', needsProof: false, hasProof: true, allowedActions: ['ADD_PROOF'], amountPaisa: '500000', ...overrides }) as PaymentDto;

  it('TOP-036 the main action is "Add screenshot" only while it waits for one; "Change" while it can still change', () => {
    expect(proof.statusMainAction(payment({ needsProof: true, hasProof: false }))).toBe('addScreenshot');
    expect(proof.statusMainAction(payment({}))).toBe('backHome');
    expect(proof.statusMainAction(payment({ stage: 'ADDED', needsProof: true }))).toBe('backHome');
    // An older server sends no needsProof: the screen is as before.
    expect(proof.statusMainAction(payment({ needsProof: undefined }))).toBe('backHome');
    expect(proof.statusMainAction(undefined)).toBe('backHome');
    expect(proof.canChangeScreenshot(payment({}))).toBe(true);
    expect(proof.canChangeScreenshot(payment({ allowedActions: [] }))).toBe(false);
    expect(proof.canChangeScreenshot(payment({ hasProof: false }))).toBe(false);
  });

  it('TOP-036 S6 keeps one "Back to home" Button, secondary under "Add screenshot", which is shown only while needed', () => {
    const source = parse('screens/distributor/topup/TopupStatusScreen.tsx');
    const backHome = byLabel(source, 'Button', 'topup.status.backHome');
    expect(backHome).toHaveLength(1);
    expect(attr(backHome[0], 'onPress')).toBe('backHome');
    expect(attr(backHome[0], 'variant')).toBe("addMain ? 'secondary' : 'primary'");
    const add = byLabel(source, 'Button', 'topup.status.addScreenshot');
    expect(add).toHaveLength(1);
    expect(conditionsAround(add[0])).toContain('addMain');
    expect(attr(add[0], 'onPress')).toBe('shot.add');
    const text = source.getFullText();
    expect(text).toMatch(/const addMain = statusMainAction\(topup\.data\) === 'addScreenshot';/);
    // "Back to home" sits above "Add screenshot" (a secondary above the main one).
    expect(text.indexOf("label={t('topup.status.backHome')}")).toBeLessThan(text.indexOf("label={t('topup.status.addScreenshot')}"));
    expect(text).toMatch(/<StatusChip tone="warning" icon="photo" label=\{t\('topup\.status\.needsScreenshot'\)\} \/>/);
  });

  it('TOP-036 the add flow picks, uploads, then attaches the file; a lost answer resends only the attach', () => {
    const hook = read('screens/distributor/topup/useTopupScreenshot.ts');
    expect(hook).toMatch(/pickAndUploadFile\(\{ purpose: 'TOPUP_PROOF', quality: 0\.5 \}\)/);
    expect(hook).toMatch(/addTopupProof\(paymentId, fileId\)/);
    expect(hook).toMatch(/let fileId = kept\.current;/);
    expect(hook).toMatch(/failure\.code === 'TOPUP_NOT_PENDING'/);
    expect(read('screens/distributor/shared/api.ts')).toMatch(/api\.post<PaymentDto>\(`\$\{path\('\/payments\/:id', id\)\}\/proof`, \{ proofFileId \}\)/);
  });

  it('TOP-036 Tell us you paid: the screenshot stays optional; "Needed to add the money"; "Sent. Now add the screenshot."', () => {
    expect(en.topup.tellUs.screenshotHelp).toBe('Needed to add the money');
    expect(en.topup.tellUs.sentNoScreenshot).toBe('Sent. Now add the screenshot.');
    const source = read('screens/distributor/topup/TopupTellUsScreen.tsx');
    expect(source).toMatch(/body\.proofFileId \? t\('topup\.tellUs\.sent'\) : t\('topup\.tellUs\.sentNoScreenshot'\)/);
    expect(source).toMatch(/\{t\('topup\.tellUs\.screenshotHelp'\)\}/);
    // The send button still doesn't wait for a screenshot.
    expect(source).toMatch(/const sendEnabled = amountOk && proof\.kind !== 'uploading';/);
  });

  it('TOP-037 History and Home point at a top-up that still needs its screenshot (Home: the oldest one)', () => {
    const list = [
      payment({ id: 'newest', needsProof: true, hasProof: false }),
      payment({ id: 'middle' }),
      payment({ id: 'oldest', needsProof: true, hasProof: false }),
    ];
    expect(proof.oldestNeedingScreenshot(list)?.id).toBe('oldest');
    expect(proof.oldestNeedingScreenshot([payment({})])).toBeNull();
    expect(proof.oldestNeedingScreenshot(undefined)).toBeNull();
    const wallet = read('screens/distributor/WalletScreen.tsx');
    expect(wallet).toMatch(/const waiting = needsScreenshot\(payment\);/);
    expect(wallet).toMatch(/<StatusChip tone="warning" icon="photo" label=\{t\('topup\.status\.needsScreenshot'\)\} \/>/);
    const home = read('screens/distributor/HomeScreen.tsx');
    expect(home).toMatch(/const needsShot = showPending \? oldestNeedingScreenshot\(mine\.data\) : null;/);
    expect(home).toMatch(/accessibilityHint=\{t\('wallet\.card\.needsScreenshotHint'\)\}/);
  });
});

describe('UXQ-036 The batch\'s shop copy: plain words within the budgets', () => {
  /** Every string under a node of the English resources. */
  function strings(node: unknown, prefix: string): [string, string][] {
    if (typeof node === 'string') return [[prefix, node]];
    if (!node || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, value]) => strings(value, prefix ? `${prefix}.${key}` : key));
  }

  const NEW_COPY: [string, string][] = [
    ...strings(en.cylinders, 'cylinders'),
    ...strings(en.confirm, 'confirm'),
    ...strings({ second: en.customers.second, others: en.customers.others, edit: en.customers.list.edit }, 'customers'),
    ...strings(
      {
        hadNoneSub: en.home.cases.hadNoneSub,
        noAnswer: en.home.cases.noAnswer,
        cylinders: en.home.tiles.cylinders,
      },
      'home',
    ),
    ...strings(
      {
        givenOf: en.orders.detail.givenOf,
        giveReason: en.orders.detail.giveReason,
        takeBackReason: en.orders.detail.takeBackReason,
        expectedWhy: en.orders.detail.expectedWhy,
        officeLooking: en.orders.detail.officeLooking,
        list: en.orders.list.givenOf,
      },
      'orders',
    ),
    ...strings(
      {
        sentNoScreenshot: en.topup.tellUs.sentNoScreenshot,
        needsScreenshot: en.topup.status.needsScreenshot,
        screenshotWhy: en.topup.status.screenshotWhy,
        addScreenshot: en.topup.status.addScreenshot,
        hint: en.wallet.card.needsScreenshotHint,
      },
      'topup',
    ),
  ];

  it('UXQ-036 no banned word (UX_PRINCIPLES §5.3), no raw code, no brackets on the phone', () => {
    const banned = /\b(ledger|reconcil\w*|idempoten\w*|client|admin|fee|charged|debit|credit\w*|on hold|pending|mismatch|holder|custody|case|module|pilot|engineering|legacy|OTP|submit|OK|invalid|error|No internet|job|run|skipped|hand over|hand back)\b/i;
    for (const [key, text] of NEW_COPY) {
      expect([key, banned.test(text)]).toEqual([key, false]);
      expect([key, /[()[\];]/.test(text)]).toEqual([key, false]);
      expect([key, /\b[A-Z]+_[A-Z_]+\b/.test(text)]).toEqual([key, false]);
    }
  });

  it('UXQ-036 chips at most 3 words, buttons at most 3 (the maker ghost names the office), toasts at most 6', () => {
    const chips = [en.cylinders.batch.moreMakers, en.topup.status.needsScreenshot, en.customers.others.staff, en.confirm.by.via.LINK_SHARED, en.confirm.by.via.SMS_REPLY];
    for (const chip of chips) expect(words(chip)).toBeLessThanOrEqual(3);
    const buttons = [
      en.cylinders.add,
      en.cylinders.batch.start,
      en.cylinders.scan.save,
      en.cylinders.scan.done,
      en.cylinders.scan.addStamps,
      en.cylinders.scan.scanAgain,
      en.cylinders.scan.typeSerial,
      en.cylinders.scan.otherDate,
      en.cylinders.fix.back,
      en.topup.status.addScreenshot,
      en.confirm.card.fixNumber,
      en.customers.second.add,
    ];
    for (const button of buttons) expect([button, words(button) <= 3]).toEqual([button, true]);
    for (const toast of [en.cylinders.scan.toast_plural, en.topup.tellUs.sentNoScreenshot, en.customers.others.removed, en.cylinders.fix.saved]) {
      expect(words(toast)).toBeLessThanOrEqual(6);
    }
    // Helper lines at most 8 words.
    for (const helper of [en.cylinders.oldLabelsHint, en.cylinders.scan.oldLabelHelp, en.topup.tellUs.screenshotHelp, en.topup.status.screenshotWhy]) {
      expect(words(helper)).toBeLessThanOrEqual(8);
    }
  });
});
