import { useState, type ReactNode } from 'react';
import type { ConfirmationView, OrderDto } from '@smartfleet/shared-types';
import { useTranslation } from 'react-i18next';
import { ApiError, toApiError } from '../../api/errors';
import { useAppConfig } from '../../hooks/useAppConfig';
import { useNow } from '../../hooks/useNow';
import { AddMore, Button, ErrorState, SkeletonText, useConfirm, useToast } from '../../ui';
import { AnswerChip } from '../problems/answer';
import { answeredByOther } from '../problems/answerChip';
import { AnsweredBy } from './answer/AnsweredBy';
import { answerLines, sectionActions, sendLine, type SectionAction } from './answer/answerSection';
import { sendFailure } from './answer/sendFailure';
import { TextReplies } from './answer/TextReplies';
import { useInvalidateOrder, useNewConfirmationLink, useOrderConfirmation } from './api';
import { whenText } from './format';
import { ResendLinkDialog } from './ResendLinkDialog';
import { TestReplyDialog } from './TestReplyDialog';

/** The confirmation view of a delivered order, while confirmations are on; `enabled` false otherwise. */
export function useAnswerOf(order: OrderDto) {
  const { config } = useAppConfig();
  const enabled = config.features.confirmations && order.stage === 'DELIVERED' && Boolean(order.confirmation);
  const query = useOrderConfirmation(order.id, enabled);
  return { enabled, query };
}

/** The refusals that mean "nothing to show here": switched off, not delivered, no confirmation row. */
function hidesSection(error: unknown): boolean {
  return toApiError(error).is('FEATURE_DISABLED', 'CONFIRM_NOT_READY', 'NOT_FOUND');
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="sf-order__section" aria-label={title}>
      <h3 className="sf-order__section-title">{title}</h3>
      {children}
    </section>
  );
}

type AnswerDialog = 'resend' | 'test';

/** The section's buttons (b1208 U-30): Resend link…, Make a new link…, Test text reply…; never in the footer. */
function AnswerActions({
  order,
  view,
  actions,
  onOpen,
}: {
  order: OrderDto;
  view: ConfirmationView;
  actions: readonly SectionAction[];
  onOpen: (dialog: AnswerDialog) => void;
}) {
  const { t } = useTranslation('orders');
  const confirm = useConfirm();
  const toast = useToast();
  const invalidate = useInvalidateOrder(order.id);
  const newLink = useNewConfirmationLink(order.id);

  // "Make a new link…" (U-25): the old link stops; an unanswered expired link opens again for another lifetime.
  const makeNewLink = async () => {
    const { ok } = await confirm({
      title: t('answer.newLink.title', { no: order.shortCode }),
      body: t('answer.newLink.body'),
      tone: view.status === 'PENDING' ? 'warning' : 'default',
      confirmLabel: t('answer.newLink.confirm'),
      action: async () => {
        try {
          await newLink.mutateAsync();
        } catch (error) {
          const failure = toApiError(error);
          // Answered meanwhile: the section shows the answer once it refreshes.
          if (failure.is('CONFIRM_CLOSED')) void invalidate();
          throw failure.isNetwork ? new ApiError('UNKNOWN', null, {}, sendFailure(failure), null) : failure;
        }
      },
    });
    if (!ok) return;
    toast.success(t('answer.newLink.toast'));
    void invalidate();
  };

  return (
    <div className="sf-order__answer-actions">
      {actions.map((action) => {
        switch (action.id) {
          case 'RESEND':
            return (
              <Button key={action.id} onClick={() => onOpen('resend')}>
                {t('answer.actions.resend')}
              </Button>
            );
          case 'NEW_LINK':
            return (
              <Button key={action.id} variant={action.main ? 'secondary' : 'ghost-danger'} onClick={() => void makeNewLink()}>
                {t('answer.actions.newLink')}
              </Button>
            );
          default:
            return (
              <Button key={action.id} variant="ghost" onClick={() => onOpen('test')}>
                {t('answer.actions.testReply')}
              </Button>
            );
        }
      })}
    </div>
  );
}

/** "Sends (n)": the send log, newest first, each naming who it went to and who sent it (office only). */
function SendLog({ view, now }: { view: ConfirmationView; now: number }) {
  const { t } = useTranslation('orders');
  const sends = view.sends ?? [];
  if (sends.length === 0) return null;
  return (
    <AddMore variant="toggle" label={t('answer.sends', { count: sends.length })}>
      <ul className="sf-order__log">
        {sends.map((send, index) => (
          <li key={`${send.at}-${index}`} className="sf-order__log-row">
            {sendLine(send, 'log', now)}
          </li>
        ))}
      </ul>
    </AddMore>
  );
}

/**
 * The "Customer answer" section of the order drawer (Inc 2, UX_ADMIN §3.2; b1208 U-30), after Cylinders, only
 * while customer confirmation is on and the order has one. Lines: the chip (incl. "Not confirmed") and the time;
 * who answered and how it came; the comment; the no-answer line; the last send and "Driver sent 2 of 5"; "Link open
 * until …" while open. Buttons, here and never in the footer (the footer keeps 4 buttons at most): "Resend link…"
 * while the link is open, "Make a new link…" while it is open or expired without an answer (on an expired link the
 * main one: it opens the link again, U-25), "Test text reply…" on a test server. Then "Sends (n)" and "Text
 * replies". "Copy customer link" is gone: Copy is a choice inside "Resend link…". The answer never changes money.
 */
export function CustomerAnswerSection({ order, answer }: { order: OrderDto; answer: ReturnType<typeof useAnswerOf> }) {
  const { t } = useTranslation('orders');
  const now = useNow(60_000);
  const [dialog, setDialog] = useState<AnswerDialog | null>(null);
  const { enabled, query } = answer;
  if (!enabled) return null;
  if (query.isError && !query.data && hidesSection(query.error)) return null;

  let body: ReactNode;
  const view = query.data;
  if (query.isPending) {
    body = <SkeletonText lines={2} />;
  } else if (!view) {
    body = (
      <ErrorState compact error={query.error} title={t('answer.loadFailed')} onRetry={() => void query.refetch()} retrying={query.isFetching} />
    );
  } else {
    const lines = answerLines(view, now);
    const actions = sectionActions(view);
    body = (
      <>
        {lines.chip ? (
          <p className="sf-order__line">
            <AnswerChip value={lines.chip} byOther={answeredByOther(view.answeredBy)} />
            {view.respondedAt ? <span className="sf-orders__muted">{whenText(view.respondedAt, now)}</span> : null}
          </p>
        ) : null}
        <AnsweredBy view={view} />
        {lines.comment ? <p className="sf-order__quote">{lines.comment}</p> : null}
        {lines.noAnswer ? <p className="sf-orders__muted">{lines.noAnswer}</p> : null}
        {lines.lastSend ? <p className="sf-orders__muted">{lines.lastSend}</p> : null}
        {lines.driverSends ? <p className="sf-orders__muted">{lines.driverSends}</p> : null}
        {lines.openUntil ? <p className="sf-orders__muted">{lines.openUntil}</p> : null}
        {actions.length > 0 ? <AnswerActions order={order} view={view} actions={actions} onOpen={setDialog} /> : null}
        <SendLog view={view} now={now} />
        <TextReplies replies={view.replies} now={now} />
      </>
    );
  }
  return (
    <>
      <Section title={t('answer.title')}>{body}</Section>
      {view && dialog === 'resend' ? <ResendLinkDialog order={order} view={view} onClose={() => setDialog(null)} /> : null}
      {view && dialog === 'test' ? <TestReplyDialog order={order} view={view} onClose={() => setDialog(null)} /> : null}
    </>
  );
}
