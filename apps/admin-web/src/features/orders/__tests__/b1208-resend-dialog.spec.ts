import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ConfirmationRecipientOption, ConfirmationView, OrderDto } from '@smartfleet/shared-types';
import { ApiError } from '../../../api/errors';
import { findAll, findOne, runtime, textOf, type El } from '../../../test/miniReact';
import { SOMEONE_ELSE } from '../answer/resendModel';
import { ResendLinkDialog } from '../ResendLinkDialog';

/**
 * The b1208 review's fixes to "Resend link…" (office website findings WEB-8 and WEB-2), through the dialog itself:
 * the reviewer's probe (`zz-rv4-resend.probe.ts`) with its expectations turned to the fixed behaviour. The dialog
 * runs as a function under the hook runtime of `test/miniReact.ts`; the kit's components are stand-ins whose props
 * the test calls; the send and the number check are jest mocks.
 */

jest.mock('react', () => {
  const helper = jest.requireActual<typeof import('../../../test/miniReact')>('../../../test/miniReact');
  return helper.reactWithRuntime(jest.requireActual<Record<string, unknown>>('react'));
});
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());
jest.mock('react-i18next', () => ({
  useTranslation: (ns: string | string[]) => {
    const i18n = (jest.requireMock('../../../i18n') as { default: { t: (key: string, options?: object) => string } }).default;
    return { t: (key: string, options?: object) => i18n.t(key, { ns, ...(options ?? {}) }) };
  },
}));
jest.mock('lucide-react', () => ({ Copy: 'Copy', MessageCircle: 'MessageCircle', MessageSquareText: 'MessageSquareText' }));
jest.mock('../../../ui', () => {
  const { stub } = jest.requireActual<typeof import('../../../test/miniReact')>('../../../test/miniReact');
  const toast = { success: jest.fn(), error: jest.fn() };
  return {
    Button: stub('Button'),
    Field: stub('Field'),
    InlineAlert: stub('InlineAlert'),
    Modal: stub('Modal'),
    PhoneInput: stub('PhoneInput'),
    RadioCards: stub('RadioCards'),
    TextInput: stub('TextInput'),
    useToast: () => toast,
    __toast: toast,
  };
});
jest.mock('../api', () => {
  const send = { isPending: false, mutate: jest.fn(), resetKey: jest.fn() };
  const pick = { isPending: false, mutate: jest.fn(), resetKey: jest.fn() };
  const invalidate = jest.fn();
  return { useSendConfirmation: () => send, usePickRecipient: () => pick, useInvalidateOrder: () => invalidate, __send: send, __pick: pick };
});

const ui = jest.requireMock('../../../ui') as {
  Button: unknown;
  InlineAlert: unknown;
  PhoneInput: unknown;
  RadioCards: unknown;
  TextInput: unknown;
  __toast: { success: jest.Mock };
};
const apiMock = jest.requireMock('../api') as {
  __send: { mutate: jest.Mock; resetKey: jest.Mock };
  __pick: { mutate: jest.Mock };
};
const send = apiMock.__send;
const pick = apiMock.__pick;

function option(over: Partial<ConfirmationRecipientOption>): ConfirmationRecipientOption {
  return {
    key: 'MAIN',
    kind: 'MAIN',
    contactId: null,
    name: 'Sana',
    phoneE164: '+923001234567',
    phoneDisplay: '0300 1234567',
    blocked: null,
    smsOk: true,
    lastAnswer: null,
    sent: null,
    ...over,
  };
}

function viewWith(options: ConfirmationRecipientOption[]): ConfirmationView {
  return { orderId: 'o1', orderShortCode: 'AG-0142', status: 'PENDING', recipientOptions: options, defaultRecipientKey: 'MAIN' } as unknown as ConfirmationView;
}

interface DialogProps {
  order: OrderDto;
  view: ConfirmationView;
  onClose: () => void;
}

const order = { id: 'o1', shortCode: 'AG-0142' } as unknown as OrderDto;
const onClose = jest.fn();
let props: DialogProps = { order, view: viewWith([option({})]), onClose };
const render = (): unknown => runtime.render(ResendLinkDialog as unknown as (p: DialogProps) => unknown, props);

const mainButton = (tree: unknown) => findOne(tree, (el) => el.type === ui.Button && el.props.variant === 'primary');
const press = () => (mainButton(render()).props.onClick as () => void)();
const radioWith = (value: string) => (tree: unknown) =>
  findOne(tree, (el) => el.type === ui.RadioCards && Array.isArray(el.props.options) && (el.props.options as Array<{ value: string }>).some((o) => o.value === value));
const howCards = radioWith('COPY');
const sendToCards = radioWith(SOMEONE_ELSE);
const choose = (cards: (tree: unknown) => El, value: string) => (cards(render()).props.onChange as (next: string) => void)(value);
const smsCard = (tree: unknown) => (howCards(tree).props.options as Array<{ value: string; disabled?: boolean; disabledReason?: string }>).find((o) => o.value === 'SMS')!;
const notices = (tree: unknown) => findAll(tree, (el) => el.type === ui.InlineAlert && el.props.tone === 'warning').map(textOf);

type SendCallbacks = { onSuccess: (answer: unknown) => Promise<void> | void; onError: (failure: unknown) => void };
const lastSend = () => send.mutate.mock.calls[send.mutate.mock.calls.length - 1] as [unknown, SendCallbacks];
type PickCallbacks = { onSuccess: (answer: ConfirmationRecipientOption) => void; onError: (failure: unknown) => void };
const lastPick = () => pick.mutate.mock.calls[pick.mutate.mock.calls.length - 1] as [unknown, PickCallbacks];

function typeSomeone(name: string, phone: string): void {
  const tree = render();
  const nameInput = findOne(tree, (el) => el.type === ui.TextInput && el.props.maxLength === 80);
  (nameInput.props.onChange as (event: unknown) => void)({ target: { value: name } });
  (findOne(render(), (el) => el.type === ui.PhoneInput).props.onChange as (phone: string) => void)(phone);
}

const globals = globalThis as unknown as { navigator?: unknown; window?: unknown };
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function clipboard(...answers: Array<'refuse' | 'ok'>) {
  const writeText = jest.fn((_text: string) => (answers.shift() === 'ok' ? Promise.resolve() : Promise.reject(new Error('NotAllowedError'))));
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText } }, configurable: true });
  return writeText;
}

beforeEach(() => {
  runtime.reset();
  send.mutate.mockReset();
  send.resetKey.mockReset();
  pick.mutate.mockReset();
  onClose.mockReset();
  ui.__toast.success.mockReset();
  props = { order, view: viewWith([option({})]), onClose };
});

afterAll(() => {
  if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  delete globals.window;
});

describe('RV-WEB-8 Resend link…: a press after a blocked copy or tab never sends again', () => {
  it('MSG-043 RV-WEB-8 after "Copy link" whose clipboard write was refused, the next press copies the same link: no second send', async () => {
    const writeText = clipboard('refuse', 'ok');
    choose(howCards, 'COPY');
    press();
    expect(send.mutate).toHaveBeenCalledTimes(1);
    expect(lastSend()[0]).toEqual({ channel: 'COPY' });
    await lastSend()[1].onSuccess({ view: props.view, url: 'https://example.test/c/TOKEN', whatsappUrl: null, message: 'm' });

    const tree = render();
    expect(findAll(tree, (el) => el.type === 'input' && el.props.readOnly === true).map((el) => el.props.value)).toEqual(['https://example.test/c/TOKEN']);
    expect(onClose).not.toHaveBeenCalled();
    expect(mainButton(tree).props.children).toBe('Copy link');

    press();
    await Promise.resolve();
    await Promise.resolve();
    expect(send.mutate).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenLastCalledWith('https://example.test/c/TOKEN');
    expect(ui.__toast.success).toHaveBeenCalledWith('Link copied');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(send.resetKey).toHaveBeenCalledTimes(1); // only the How change
  });

  it('MSG-043 RV-WEB-8 a clipboard refused again keeps the link to copy by hand, and still sends nothing', async () => {
    clipboard('refuse', 'refuse');
    choose(howCards, 'COPY');
    press();
    await lastSend()[1].onSuccess({ view: props.view, url: 'https://example.test/c/TOKEN', whatsappUrl: null, message: 'm' });
    press();
    await Promise.resolve();
    await Promise.resolve();
    expect(send.mutate).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(findAll(render(), (el) => el.type === 'input' && el.props.readOnly === true)).toHaveLength(1);
  });

  it('MSG-043 RV-WEB-8 after a blocked WhatsApp tab, the next press opens the same link: no second send', async () => {
    const tab = { opener: {} as unknown, location: { href: '' }, close: jest.fn() };
    const open = jest.fn<() => unknown>().mockReturnValueOnce(null).mockReturnValueOnce(tab);
    globals.window = { open };
    choose(howCards, 'WHATSAPP');
    press();
    expect(send.mutate).toHaveBeenCalledTimes(1);
    await lastSend()[1].onSuccess({ view: props.view, url: null, whatsappUrl: 'https://wa.me/923001234567?text=hi', message: 'hi' });
    expect(onClose).not.toHaveBeenCalled();
    expect(mainButton(render()).props.children).toBe('Open WhatsApp');

    press();
    expect(send.mutate).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe('https://wa.me/923001234567?text=hi');
    expect(ui.__toast.success).toHaveBeenCalledWith('WhatsApp opened for Sana');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('MSG-043 RV-WEB-8 a new choice after the fallback is a new send', async () => {
    clipboard('refuse');
    choose(howCards, 'COPY');
    press();
    await lastSend()[1].onSuccess({ view: props.view, url: 'https://example.test/c/TOKEN', whatsappUrl: null, message: 'm' });
    globals.window = { open: jest.fn(() => null) };
    choose(howCards, 'WHATSAPP');
    expect(findAll(render(), (el) => el.type === 'input' && el.props.readOnly === true)).toHaveLength(0);
    press();
    expect(send.mutate).toHaveBeenCalledTimes(2);
    expect(lastSend()[0]).toEqual({ channel: 'WHATSAPP', recipient: { kind: 'MAIN' } });
  });
});

describe('RV-WEB-2 Resend link…: a text to "Someone else" asks the server about the number first', () => {
  it('MSG-043 RV-WEB-2 the customer is no team phone, the typed number is: Text can be picked, the number is checked, then the text goes', () => {
    props = { order, view: viewWith([option({ smsOk: false })]), onClose };
    choose(sendToCards, SOMEONE_ELSE);
    typeSomeone('Team', '+923009999999');
    expect(smsCard(render())).toMatchObject({ disabled: false });
    choose(howCards, 'SMS');
    expect(mainButton(render()).props.children).toBe('Send text');

    press();
    expect(send.mutate).not.toHaveBeenCalled();
    expect(pick.mutate).toHaveBeenCalledTimes(1);
    expect(lastPick()[0]).toEqual({ kind: 'NEW', name: 'Team', phone: '+923009999999' });
    lastPick()[1].onSuccess(option({ key: 'c-team', kind: 'OTHER', contactId: 'c-team', name: 'Team', phoneE164: '+923009999999', smsOk: true }));
    expect(send.mutate).toHaveBeenCalledTimes(1);
    expect(lastSend()[0]).toEqual({ channel: 'SMS', recipient: { kind: 'NEW', name: 'Team', phone: '+923009999999' } });
    void lastSend()[1].onSuccess({ view: props.view, url: null, whatsappUrl: null, message: null });
    expect(ui.__toast.success).toHaveBeenCalledWith('Text sent to Team');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('MSG-043 RV-WEB-2 a listed team phone gives the typed number nothing: when the server says no text can reach it, nothing is sent', () => {
    props = { order, view: viewWith([option({ smsOk: true })]), onClose };
    choose(sendToCards, SOMEONE_ELSE);
    typeSomeone('Ali', '+923012345678');
    // How was Text for Sana; it stays Text for the typed number until the server says otherwise.
    expect(mainButton(render()).props.children).toBe('Send text');

    press();
    expect(pick.mutate).toHaveBeenCalledTimes(1);
    lastPick()[1].onSuccess(option({ key: 'c-ali', kind: 'OTHER', contactId: 'c-ali', name: 'Ali', phoneE164: '+923012345678', smsOk: false }));
    const tree = render();
    expect(send.mutate).not.toHaveBeenCalled();
    expect(ui.__toast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(notices(tree)).toEqual(["Texts can't go to Ali now. Nothing was sent."]);
    expect(mainButton(tree).props.children).toBe('Open WhatsApp');
    expect(smsCard(tree)).toMatchObject({ disabled: true, disabledReason: 'Texts are off' });
  });

  it('MSG-043 RV-WEB-2 a number the server said "no" for, typed again with Text picked meanwhile, is asked again: nothing is sent', () => {
    props = { order, view: viewWith([option({ smsOk: true })]), onClose };
    choose(sendToCards, SOMEONE_ELSE);
    typeSomeone('Ali', '+923012345678');
    press();
    lastPick()[1].onSuccess(option({ key: 'c-ali', kind: 'OTHER', contactId: 'c-ali', name: 'Ali', phoneE164: '+923012345678', smsOk: false }));
    expect(mainButton(render()).props.children).toBe('Open WhatsApp');

    // A typo fixed the long way: another number, Text picked for it, then the first number again.
    const typePhone = (phone: string) => (findOne(render(), (el) => el.type === ui.PhoneInput).props.onChange as (next: string) => void)(phone);
    typePhone('+923012345679');
    choose(howCards, 'SMS');
    typePhone('+923012345678');
    expect(smsCard(render())).toMatchObject({ disabled: true, disabledReason: 'Texts are off' });

    press();
    expect(send.mutate).not.toHaveBeenCalled();
    expect(pick.mutate).toHaveBeenCalledTimes(2);
    expect(lastPick()[0]).toEqual({ kind: 'NEW', name: 'Ali', phone: '+923012345678' });
    lastPick()[1].onSuccess(option({ key: 'c-ali', kind: 'OTHER', contactId: 'c-ali', name: 'Ali', phoneE164: '+923012345678', smsOk: false }));
    const tree = render();
    expect(send.mutate).not.toHaveBeenCalled();
    expect(ui.__toast.success).not.toHaveBeenCalled();
    expect(notices(tree)).toEqual(["Texts can't go to Ali now. Nothing was sent."]);
    expect(mainButton(tree).props.children).toBe('Open WhatsApp');
  });

  it('MSG-043 RV-WEB-2 a staff or wrong number refused by the check shows under the number, and nothing is sent', () => {
    props = { order, view: viewWith([option({ smsOk: false })]), onClose };
    choose(sendToCards, SOMEONE_ELSE);
    typeSomeone('Guard', '+923001112223');
    choose(howCards, 'SMS');
    press();
    lastPick()[1].onError(new ApiError('CLIENT_PHONE_IS_STAFF', 409, { field: 'phone' }, null, null));
    const phoneField = findAll(render(), (el) => el.props.label === 'Mobile number');
    expect(phoneField).toHaveLength(1);
    expect(typeof phoneField[0]!.props.error).toBe('string');
    expect(send.mutate).not.toHaveBeenCalled();
  });
});
