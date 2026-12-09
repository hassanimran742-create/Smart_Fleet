import type { ConfirmationReplyDto } from '@smartfleet/shared-types';
import { useTranslation } from 'react-i18next';
import { AddMore } from '../../../ui';
import { replyLine } from './answerSection';

/**
 * "Text replies (n)" (b1208 U-30, contacts §2.16, office only): a folding list of each text received for this order,
 * newest first, with what it did ("Saved as the answer", "Not understood", "From a staff number"…); a reply played
 * with "Test text reply…" adds a muted "test". Hidden while there are none.
 */
export function TextReplies({ replies, now }: { replies: readonly ConfirmationReplyDto[] | null | undefined; now: number }) {
  const { t } = useTranslation('orders');
  if (!replies || replies.length === 0) return null;
  return (
    <AddMore variant="toggle" label={t('answer.replies.toggle', { count: replies.length })}>
      <ul className="sf-order__log">
        {replies.map((reply) => {
          const line = replyLine(reply, now);
          return (
            <li key={reply.id} className="sf-order__log-row">
              <span className="sf-order__quote">{line.text}</span>
              <span className="sf-orders__muted">
                {line.outcome}
                {line.test ? <span className="sf-order__test">{t('answer.replies.test')}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </AddMore>
  );
}
