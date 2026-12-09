import type { TFunction } from 'i18next';
import type { ConfirmationAnsweredBy, ConfirmationAnswerSource, ConfirmationRecipientKind, ConfirmationView } from '@smartfleet/shared-types';
import { phoneText } from '../shared/format';

/**
 * b1208 (change 7, contacts §2.14; BUILD_SPEC U-30 line 2): who answered the customer link and how the answer
 * came, for the shop's answer card. Plain logic over the shared types (and `shared/format.ts`), so the API's
 * unit tests can load it; `AnsweredByLine.tsx` only renders it.
 *
 * - Who: the customer's own number, the second number, or another person (amber: "Confirmed by other person:
 *   Ali, 0301 2345678"). The order's own link (no recipient) names nobody.
 * - How, always, from `answeredBy.source`: "WhatsApp link", "Text link" or "By text reply"; nothing for the
 *   order's own link. A WhatsApp link passes through the driver's phone, so the caption lets the shop tell such
 *   an answer apart (BUILD_SPEC §8.1 Q2).
 */

/** How an answer came, when it isn't the order's own link (`LINK`). */
export type AnswerVia = Exclude<ConfirmationAnswerSource, 'LINK'>;

const VIAS: ReadonlySet<string> = new Set<AnswerVia>(['LINK_SHARED', 'LINK_SMS', 'SMS_REPLY']);
const KINDS: ReadonlySet<string> = new Set<ConfirmationRecipientKind>(['MAIN', 'SECOND', 'OTHER']);

export interface AnsweredByLine {
  /** The recipient who answered; null for the order's own (unaddressed) link, which names nobody. */
  who: { kind: ConfirmationRecipientKind; name: string; phone: string } | null;
  /** The channel caption; null for the order's own link. */
  via: AnswerVia | null;
}

/** Who answered and how, from an `answeredBy`; null when there is nothing to say. */
export function answeredByOf(by: ConfirmationAnsweredBy | null | undefined): AnsweredByLine | null {
  if (!by) return null;
  const who = by.kind && KINDS.has(by.kind) ? { kind: by.kind, name: by.name ?? '', phone: by.phoneE164 ?? '' } : null;
  const via = VIAS.has(by.source) ? (by.source as AnswerVia) : null;
  return who || via ? { who, via } : null;
}

/** The card's line, once the customer answered; null before (or with nothing to say). */
export function answeredByLineOf(view: Pick<ConfirmationView, 'status' | 'answeredBy'>): AnsweredByLine | null {
  return view.status === 'ANSWERED' ? answeredByOf(view.answeredBy) : null;
}

export interface AnsweredByWords {
  /** "Customer's number · 0300 1234567"; null for the order's own link. */
  text: string | null;
  /** Another person's answer is amber with the `warn` icon; the customer's own is grey with `customer`. */
  tone: 'secondary' | 'warning';
  icon: 'customer' | 'warn';
  /** The muted channel caption: "WhatsApp link", "Text link", "By text reply". */
  via: string | null;
}

/** The words of an answered-by line. Phone numbers never split across two lines (review23 ux-11). */
export function answeredByWords(line: AnsweredByLine, t: TFunction): AnsweredByWords {
  const via = line.via ? t(`confirm.by.via.${line.via}`) : null;
  const who = line.who;
  if (!who) return { text: null, tone: 'secondary', icon: 'customer', via };
  if (who.kind === 'OTHER') {
    // b1208 review (SRV-5): an answer from a number that is no longer the customer's comes with no name.
    const name = who.name.trim();
    const key = name ? 'confirm.by.OTHER' : 'confirm.by.OTHER_UNNAMED';
    return { text: t(key, { name, phone: phoneText(who.phone) }), tone: 'warning', icon: 'warn', via };
  }
  const text = who.kind === 'SECOND' ? t('confirm.by.SECOND', { phone: phoneText(who.phone) }) : t('confirm.by.MAIN', { phone: phoneText(who.phone) });
  return { text, tone: 'secondary', icon: 'customer', via };
}
