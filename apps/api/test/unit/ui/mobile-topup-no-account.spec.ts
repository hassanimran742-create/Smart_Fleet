/**
 * The shop app's Add money without a company account (the owner, 2026-12-12: "Will NOT do the bank transactions,
 * only screenshots and admin approval confirm top-ups. Don't need bank details"). `GET /payments/topup-info`
 * answers `account: null` while `topup.account` is unset (TOP-001); the shop app 1.2.0 then shows on S4:
 *
 * - TOP-042: "Pay Rs 5,000" with its copy button and the Easypaisa / Bank app choice, the one line "Pay the office
 *   in the usual way." in place of the account card and the path, "Call office" while the office has a phone, and
 *   "I've paid" as soon as topup-info has answered. With an account, S4 is as before (TOP-009). The WhatsApp warning
 *   ("We never send account numbers on WhatsApp.") shows only with an account: without one the office may share
 *   payment details on WhatsApp (its help number), so the line could be untrue.
 * - Nothing in the app reads the account without the null check: the shared type says `TopupAccount | null`, so the
 *   strict type check refuses an unguarded read, and S4 reads it only behind its condition.
 *
 * The phone has no UI test runner: the screen is read as a syntax tree with the English copy of `i18n/en`, as the
 * other mobile specs do.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const MOBILE_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'src');
const SHARED_TYPES_SRC = path.resolve(__dirname, '..', '..', '..', '..', '..', 'packages', 'shared-types', 'src');
const HOW_TO_PAY = 'screens/distributor/topup/TopupHowToPayScreen.tsx';

/* eslint-disable @typescript-eslint/no-var-requires */
const { en } = require(path.join(MOBILE_SRC, 'i18n', 'en', 'index.ts')) as typeof import('../../../../mobile/src/i18n/en');
/* eslint-enable @typescript-eslint/no-var-requires */

const words = (text: string) => text.replace(/\{\{\w+\}\}/g, '').split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length;

// ---- Source reads (the TypeScript parser, as the other mobile specs; CRLF checkouts read as LF) -----

function read(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function parse(relative: string): ts.SourceFile {
  const file = path.join(MOBILE_SRC, relative);
  return ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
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

/** The function declaration named `name` (a component of the screen's file). */
function component(source: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const found = findAll(source, ts.isFunctionDeclaration).find((fn) => fn.name?.getText() === name);
  if (!found) throw new Error(`no function ${name}`);
  return found;
}

/** The `<Text>` elements whose children read `t('<key>')`. */
function textsWith(root: ts.Node, key: string): ts.JsxElement[] {
  return findAll(root, ts.isJsxElement).filter(
    (element) => element.openingElement.tagName.getText() === 'Text' && element.children.some((child) => child.getText() === `{t('${key}')}`),
  );
}

describe('TOP-042 S4 without a company account: one line, "Call office", and "I\'ve paid" once topup-info answered', () => {
  const source = parse(HOW_TO_PAY);
  const screen = component(source, 'TopupHowToPayScreen');

  it('TOP-042 the shared type lets the account be null, so the strict type check refuses an unguarded read', () => {
    const types = read(path.join(SHARED_TYPES_SRC, 'payment.types.ts'));
    expect(types).toMatch(/export interface TopupInfoDto \{[\s\S]*?\n {2}account: TopupAccount \| null;/);
  });

  it('TOP-042 the plain words: one short line in place of the account; the button is the app\'s "Call office"', () => {
    expect(en.topup.howToPay.usualWay).toBe('Pay the office in the usual way.');
    expect(words(en.topup.howToPay.usualWay)).toBeLessThanOrEqual(8);
    expect(en.common.actions.callOffice).toBe('Call office');
    // The anti-fraud caption keeps its words; it shows only next to a company account (the next test).
    expect(en.topup.howToPay.noWhatsApp).toBe('We never send account numbers on WhatsApp.');
  });

  it('TOP-042 "I\'ve paid" is enabled as soon as topup-info has answered, account or not', () => {
    const paid = byLabel(screen, 'Button', 'topup.howToPay.paid');
    expect(paid).toHaveLength(1);
    expect(attr(paid[0], 'disabled')).toBe('!info.data');
    expect(attr(paid[0], 'size')).toBe('lg');
  });

  it('TOP-042 the account card, the path and the WhatsApp warning show only with an account; the one line and "Call office" only without', () => {
    const withAccount = jsx(screen, 'CompanyAccount');
    expect(withAccount).toHaveLength(1);
    expect(conditionsAround(withAccount[0])).toEqual(['data.account']);
    expect(attr(withAccount[0], 'account')).toBe('data.account');
    const usual = jsx(screen, 'UsualWay');
    expect(usual).toHaveLength(1);
    expect(conditionsAround(usual[0])).toEqual(['!(data.account)']);
    // The title's copy button and the channel sit outside that choice.
    expect(conditionsAround(byLabel(screen, 'HeaderIconButton', 'topup.howToPay.copyAmount')[0])).toEqual([]);
    const channel = jsx(screen, 'SegmentedControl');
    expect(channel).toHaveLength(1);
    expect(conditionsAround(channel[0])).toEqual([]);
    // The WhatsApp warning is read once in the file, inside CompanyAccount, so only with an account: without one the
    // office may share payment details on WhatsApp (its help number), and the line could be untrue.
    expect(read(path.join(MOBILE_SRC, HOW_TO_PAY)).match(/t\('topup\.howToPay\.noWhatsApp'\)/g)).toHaveLength(1);
    const warning = textsWith(component(source, 'CompanyAccount'), 'topup.howToPay.noWhatsApp');
    expect(warning).toHaveLength(1);
    expect(conditionsAround(warning[0])).toEqual([]);
    expect(textsWith(screen, 'topup.howToPay.noWhatsApp')).toHaveLength(0);
    expect(textsWith(component(source, 'UsualWay'), 'topup.howToPay.noWhatsApp')).toHaveLength(0);
    // Nothing reads a field of the answer's account: it is handed on only inside its own condition.
    expect(screen.getText()).not.toMatch(/data\.account\.|data\.account!|info\.data\?\.account/);
  });

  it('TOP-042 "Call office" follows the app\'s pattern: shown only while the office has a phone, a secondary button', () => {
    const usualWay = component(source, 'UsualWay');
    expect(usualWay.getText()).toMatch(/const office = useOfficeContact\(\);/);
    expect(textsWith(usualWay, 'topup.howToPay.usualWay')).toHaveLength(1);
    const call = byLabel(usualWay, 'Button', 'common.actions.callOffice');
    expect(call).toHaveLength(1);
    expect(conditionsAround(call[0])).toEqual(['office.phone']);
    expect([attr(call[0], 'onPress'), attr(call[0], 'variant'), attr(call[0], 'icon')]).toEqual(['office.call', 'secondary', 'call']);
  });

  it('TOP-009 with an account, S4 is as before: the account card with "Check this name before sending." and Copy IBAN, then the path, then the WhatsApp warning', () => {
    const companyAccount = component(source, 'CompanyAccount');
    expect(jsx(companyAccount, 'AccountCard')).toHaveLength(1);
    expect(attr(jsx(companyAccount, 'PathLine')[0], 'bank')).toBe('account.bankName');
    expect(attr(jsx(companyAccount, 'AccountCard')[0], 'onCopyIban')).toBe("() => onCopy(account.iban.replace(/\\s+/g, ''))");
    const warning = textsWith(companyAccount, 'topup.howToPay.noWhatsApp');
    expect(warning).toHaveLength(1);
    expect(warning[0].getStart()).toBeGreaterThan(jsx(companyAccount, 'PathLine')[0].getStart());
    expect(attr(warning[0].openingElement, 'variant')).toBe('caption');
    const card = component(source, 'AccountCard');
    expect(textsWith(card, 'topup.howToPay.checkName')).toHaveLength(1);
    expect(byLabel(card, 'Button', 'topup.howToPay.copyIban')).toHaveLength(1);
  });
});
