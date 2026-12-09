import { TriangleAlert } from 'lucide-react';
import type { ConfirmationView } from '@smartfleet/shared-types';
import { answeredByLine } from './answerSection';

/**
 * Who answered and how it came (b1208 U-30, contacts §2.16), under the chip once answered: "From the customer's
 * number · WhatsApp link", "From the second number · text reply", "On the order's own link". An other person's
 * answer ("Confirmed by other person: Ali · +92 301 2345678 · text link") carries the warning sign: it is not the
 * customer's own, so it never closes a no-answer problem by itself (U-17).
 */
export function AnsweredBy({ view }: { view: Pick<ConfirmationView, 'status' | 'answeredBy'> }) {
  const line = answeredByLine(view);
  if (!line) return null;
  if (!line.other) return <p className="sf-orders__muted">{line.text}</p>;
  return (
    <p className="sf-order__line sf-order__answered-other">
      <TriangleAlert aria-hidden size={14} strokeWidth={2.25} />
      <span>{line.text}</span>
    </p>
  );
}
