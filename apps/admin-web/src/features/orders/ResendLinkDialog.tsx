import { useEffect, useRef, useState } from 'react';
import { Copy, MessageCircle, MessageSquareText, type LucideIcon } from 'lucide-react';
import type { ConfirmationView, OrderDto } from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import type { SendConfirmationInput } from '@smartfleet/shared-validation';
import { useTranslation } from 'react-i18next';
import { messageFor, type ApiError } from '../../api/errors';
import { Button, Field, InlineAlert, Modal, PhoneInput, RadioCards, TextInput, useToast, type RadioCardOption } from '../../ui';
import {
  checkOf,
  defaultHow,
  defaultPick,
  howChoices,
  howFor,
  needsTextCheck,
  noTextLine,
  primaryAction,
  primaryLabel,
  recipientCards,
  recipientWho,
  resendBody,
  sentToast,
  SOMEONE_ELSE,
  type ResendHandoff,
  type ResendHow,
  type ResendProblems,
  type SomeoneCheck,
  type SomeoneElseInput,
} from './answer/resendModel';
import { useInvalidateOrder, usePickRecipient, useSendConfirmation } from './api';
import { sendFailure } from './answer/sendFailure';

const HOW_ICONS: Record<ResendHow, LucideIcon> = { SMS: MessageSquareText, WHATSAPP: MessageCircle, COPY: Copy };

/**
 * "Resend link…" (b1208 confirm §2.9, U-21, U-25): the office sends the customer link again, with no count. Send to
 * (the customer, the second number, saved other people, or "Someone else" with a name and a number, saved in the
 * same call) and How (Text message, off with "Texts are off" when no text can go; WhatsApp in a new tab; Copy link,
 * the order's own link, for which Send to is hidden). One main button named by the choice. One Idempotency-Key per
 * choice: a retried press reuses it, so nothing is sent twice. Errors show the catalogue words in the dialog; a
 * closed link closes the dialog and refreshes the section. Never money.
 *
 * b1208 review:
 * - RV-WEB-2: a text to "Someone else" first asks the server about that number (`POST …/confirmation/recipients`,
 *   its `smsOk`); when no text can reach it, nothing is sent, How turns to WhatsApp and the dialog says so.
 * - RV-WEB-8: once a send succeeded but the browser blocked the copy or the new tab, the main button copies or opens
 *   that same link again: it never sends a second time.
 */
export function ResendLinkDialog({ order, view, onClose }: { order: OrderDto; view: ConfirmationView; onClose: () => void }) {
  const { t } = useTranslation(['orders', 'common']);
  const toast = useToast();
  const send = useSendConfirmation(order.id);
  const pickRecipient = usePickRecipient(order.id);
  const invalidate = useInvalidateOrder(order.id);
  const [pick, setPick] = useState<string | null>(() => defaultPick(view));
  const [how, setHow] = useState<ResendHow>(() => defaultHow(view, defaultPick(view)));
  const [someone, setSomeone] = useState<SomeoneElseInput>({ name: '', phone: '' });
  const [problems, setProblems] = useState<ResendProblems>({});
  const [alert, setAlert] = useState<string | null>(null);
  // RV-WEB-2: the server's answer for the typed "Someone else" number, and the line when no text can reach it.
  const [checked, setChecked] = useState<SomeoneCheck | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // When the browser blocks the clipboard or the new tab: the link to copy or open by hand.
  const [manualLink, setManualLink] = useState<string | null>(null);
  const [whatsappLink, setWhatsappLink] = useState<string | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const busy = send.isPending || pickRecipient.isPending;
  const check = checkOf(checked, someone);
  const handoff: ResendHandoff | null = manualLink ? { how: 'COPY', url: manualLink } : whatsappLink ? { how: 'WHATSAPP', url: whatsappLink } : null;

  useEffect(() => {
    if (manualLink) linkRef.current?.select();
  }, [manualLink]);

  /**
   * Another send from now on: its own key (a retry of the same send keeps it), and no link or line left from the
   * last one (RV-WEB-8: a link in hand belongs to the send that made it).
   */
  const newSend = () => {
    setNotice(null);
    setManualLink(null);
    setWhatsappLink(null);
    send.resetKey();
  };

  const choose = (nextPick: string | null, nextHow: ResendHow) => {
    const keptHow = howFor(view, nextPick, nextHow, nextPick === SOMEONE_ELSE ? check : null);
    if (nextPick === pick && keptHow === how) return;
    setPick(nextPick);
    setHow(keptHow);
    setProblems({});
    setAlert(null);
    newSend();
  };

  const cards: RadioCardOption[] = recipientCards(view).map((card) => ({
    value: card.value,
    label: card.label,
    description: card.description ?? undefined,
    disabled: card.disabled,
    disabledReason: card.disabledReason ?? undefined,
  }));
  const hows: RadioCardOption<ResendHow>[] = howChoices(view, pick, check).map((choice) => {
    const Icon = HOW_ICONS[choice.value];
    return {
      value: choice.value,
      label: (
        <span className="sf-resend__how">
          <Icon aria-hidden size={16} />
          <span>{choice.label}</span>
        </span>
      ),
      disabled: choice.disabled,
      disabledReason: choice.disabledReason ?? undefined,
    };
  });

  // Another name or number for Someone else is another send too: the server refuses one key for two numbers.
  const editSomeone = (patch: Partial<SomeoneElseInput>) => {
    setSomeone((prev) => ({ ...prev, ...patch }));
    newSend();
  };

  const done = (who: string) => {
    toast.success(sentToast(how, who));
    onClose();
  };

  /** A refusal of the send or of the number check: the catalogue words, under the number when they are about it. */
  const failed = (failure: ApiError) => {
    if (failure.is('CONFIRM_CLOSED')) {
      // Answered or closed meanwhile: the section shows it as it is now.
      toast.error(failure);
      void invalidate();
      onClose();
      return;
    }
    if (pick === SOMEONE_ELSE && failure.is('CLIENT_PHONE_INVALID', 'CLIENT_PHONE_IS_STAFF', 'VALIDATION_FAILED')) {
      setProblems({ phone: messageFor(failure) });
      return;
    }
    // A second number or a saved person removed meanwhile: the cards are read again.
    if (failure.is('CONFLICT_STALE_STATE')) void invalidate();
    setAlert(sendFailure(failure));
  };

  const sendNow = (body: SendConfirmationInput, who: string) => {
    // WhatsApp opens in a new tab: open it now, while the press still counts as the person's own (popup blockers).
    const tab = how === 'WHATSAPP' ? window.open('', '_blank') : null;
    send.mutate(body, {
      onSuccess: async (answer) => {
        void invalidate();
        if (how === 'WHATSAPP') {
          const url = answer.whatsappUrl;
          if (url && tab) {
            tab.opener = null;
            tab.location.href = url;
            done(who);
          } else if (url) {
            setWhatsappLink(url);
          } else {
            tab?.close();
            done(who);
          }
          return;
        }
        if (how === 'COPY' && answer.url) {
          try {
            if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
            await navigator.clipboard.writeText(answer.url);
            done(who);
          } catch {
            setManualLink(answer.url);
          }
          return;
        }
        done(who);
      },
      onError: (failure) => {
        tab?.close();
        failed(failure);
      },
    });
  };

  /** RV-WEB-2: a text to a typed number: the server says first whether one can reach it; only then is it sent. */
  const checkThenText = (body: SendConfirmationInput, who: string) => {
    const phone = normalizePkPhone(someone.phone);
    if (!body.recipient || !phone) return;
    pickRecipient.mutate(body.recipient, {
      onSuccess: (option) => {
        setChecked({ phone, smsOk: option.smsOk });
        if (option.smsOk) {
          sendNow(body, who);
          return;
        }
        // Nothing was sent: WhatsApp is the way to reach them (a new choice, so a new key).
        setHow('WHATSAPP');
        send.resetKey();
        setNotice(noTextLine(who));
      },
      onError: failed,
    });
  };

  /** RV-WEB-8: the link is in hand already: copy it again, from this press (the browser allows it now). */
  const copyAgain = async (url: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(url);
      done(recipientWho(view, pick, someone));
    } catch {
      // Still refused: the link stays in its box, selected, to copy by hand.
      linkRef.current?.select();
    }
  };

  /** RV-WEB-8: open the WhatsApp link again from this press; a tab blocked again leaves the link to click. */
  const openAgain = (url: string) => {
    const tab = window.open('', '_blank');
    if (!tab) return;
    tab.opener = null;
    tab.location.href = url;
    done(recipientWho(view, pick, someone));
  };

  const submit = () => {
    if (busy) return;
    const action = primaryAction(handoff);
    if (handoff && action === 'COPY_AGAIN') {
      void copyAgain(handoff.url);
      return;
    }
    if (handoff && action === 'OPEN_AGAIN') {
      openAgain(handoff.url);
      return;
    }
    const result = resendBody(view, how, pick, someone);
    if (result.problems) {
      setProblems(result.problems);
      return;
    }
    setProblems({});
    setAlert(null);
    setNotice(null);
    const who = recipientWho(view, pick, someone);
    if (needsTextCheck(how, pick, check)) {
      checkThenText(result.body, who);
      return;
    }
    sendNow(result.body, who);
  };

  return (
    <Modal
      open
      size="sm"
      title={t('answer.resend.title', { no: order.shortCode })}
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
            {primaryLabel(how)}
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
        {notice ? (
          <InlineAlert tone="warning" live>
            {notice}
          </InlineAlert>
        ) : null}
        {how !== 'COPY' ? (
          <Field label={t('answer.resend.sendTo')} error={problems.pick ?? null}>
            <RadioCards options={cards} value={pick} onChange={(next) => choose(next, how)} />
          </Field>
        ) : null}
        {how !== 'COPY' && pick === SOMEONE_ELSE ? (
          <div className="sf-resend__someone">
            <Field label={t('answer.resend.name')} error={problems.name ?? null}>
              <TextInput
                value={someone.name}
                maxLength={80}
                autoComplete="off"
                disabled={busy}
                onChange={(event) => editSomeone({ name: event.target.value })}
              />
            </Field>
            <Field label={t('answer.resend.phone')} error={problems.phone ?? null}>
              <PhoneInput value={someone.phone} disabled={busy} onChange={(phone) => editSomeone({ phone })} />
            </Field>
          </div>
        ) : null}
        <Field label={t('answer.resend.how')}>
          <RadioCards options={hows} value={how} onChange={(next) => choose(pick, next)} />
        </Field>
        {manualLink ? (
          <span className="sf-copy-manual">
            <input ref={linkRef} className="sf-input sf-input--mono" readOnly value={manualLink} aria-label={t('answer.resend.linkLabel')} />
            <span className="sf-copy-manual__hint">{t('common:copy.failed')}</span>
          </span>
        ) : null}
        {whatsappLink ? (
          <a className="sf-order__link" href={whatsappLink} target="_blank" rel="noopener noreferrer" onClick={() => done(recipientWho(view, pick, someone))}>
            {t('answer.resend.openWhatsApp')}
          </a>
        ) : null}
      </div>
    </Modal>
  );
}
