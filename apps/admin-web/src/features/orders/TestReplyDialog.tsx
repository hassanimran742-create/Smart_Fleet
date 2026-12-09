import { useState } from 'react';
import type { ConfirmationView, OrderDto } from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import { useTranslation } from 'react-i18next';
import { Button, Field, FilterChips, InlineAlert, Modal, PhoneInput, RadioCards, Textarea, useToast, type RadioCardOption } from '../../ui';
import { REPLY_DIGITS, replyDigitOf, textedNumbers, withReplyDigit } from './answer/answerSection';
import { sendFailure } from './answer/sendFailure';
import { useInvalidateOrder, useSimulateReply } from './api';

/** The "Other number" card. */
const OTHER_NUMBER = 'OTHER';
/** The longest reply the route takes (`smsReplySimulateSchema`). */
const TEXT_MAX = 320;

type ReplyDigit = (typeof REPLY_DIGITS)[keyof typeof REPLY_DIGITS];

/**
 * "Test text reply…" (b1208 contacts §2.16, MSG-032): on a test server with the mock SMS company, the office plays
 * a customer texting back. From: the numbers this order's link was texted to, or "Other number"; Reply: the text,
 * with the quick answers 1–4 that put their digit at its start. It goes through the same pipeline as a real reply
 * (`POST /admin/messaging/sms-replies/simulate`); the toast says what it did, and the section refreshes.
 */
export function TestReplyDialog({ order, view, onClose }: { order: OrderDto; view: ConfirmationView; onClose: () => void }) {
  const { t } = useTranslation(['orders', 'common']);
  const toast = useToast();
  const simulate = useSimulateReply();
  const invalidate = useInvalidateOrder(order.id);
  const numbers = textedNumbers(view);
  const [from, setFrom] = useState<string>(() => numbers[0]?.value ?? OTHER_NUMBER);
  const [other, setOther] = useState('');
  const [text, setText] = useState('');
  const [pressed, setPressed] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const busy = simulate.isPending;

  const sender = from === OTHER_NUMBER ? normalizePkPhone(other) : from;
  const fromOptions: RadioCardOption[] = [
    ...numbers.map((number) => ({ value: number.value, label: number.label, description: number.description ?? undefined })),
    { value: OTHER_NUMBER, label: t('answer.testReply.otherNumber') },
  ];
  const digits = Object.entries(REPLY_DIGITS) as [keyof typeof REPLY_DIGITS, ReplyDigit][];

  const submit = () => {
    if (busy) return;
    setPressed(true);
    if (!sender || !text.trim()) return;
    setAlert(null);
    simulate.mutate(
      { from: sender, text },
      {
        onSuccess: (result) => {
          toast.success(t('answer.testReply.toast', { outcome: t(`answer.replies.outcome.${result.outcome}`) }));
          void invalidate();
          onClose();
        },
        onError: (failure) => setAlert(sendFailure(failure)),
      },
    );
  };

  return (
    <Modal
      open
      size="sm"
      title={t('answer.testReply.title')}
      onClose={() => {
        if (!busy) onClose();
      }}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common:actions.goBack')}
          </Button>
          <Button variant="primary" loading={busy} onClick={submit}>
            {t('answer.testReply.send')}
          </Button>
        </>
      }
    >
      <div className="sf-order-dialog">
        {alert ? (
          <InlineAlert tone="danger" live>
            {alert}
          </InlineAlert>
        ) : null}
        <Field label={t('answer.testReply.from')} error={pressed && from !== OTHER_NUMBER && !sender ? t('answer.testReply.pickFrom') : null}>
          <RadioCards options={fromOptions} value={from} onChange={setFrom} />
        </Field>
        {from === OTHER_NUMBER ? (
          <Field label={t('answer.testReply.otherNumber')} error={pressed && !sender ? t('answer.resend.phoneInvalid') : null}>
            <PhoneInput value={other} disabled={busy} onChange={setOther} />
          </Field>
        ) : null}
        <Field label={t('answer.testReply.text')} error={pressed && !text.trim() ? t('answer.testReply.textMissing') : null}>
          <div className="sf-test-reply__text">
            <FilterChips<ReplyDigit>
              options={digits.map(([answer, digit]) => ({ value: digit, label: t(`answer.testReply.quick.${answer}`) }))}
              value={(replyDigitOf(text) as ReplyDigit | null) ?? null}
              onChange={(digit) => setText((current) => withReplyDigit(current, digit))}
            />
            <Textarea value={text} rows={2} maxLength={TEXT_MAX} disabled={busy} onChange={(event) => setText(event.target.value)} />
          </div>
        </Field>
      </div>
    </Modal>
  );
}
