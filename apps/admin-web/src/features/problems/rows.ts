import type { AnswerChipValue, CaseDto } from '@smartfleet/shared-types';
import i18n from '../../i18n';
import { formatPhone } from '../../i18n/format';

/**
 * The words of one Customer problems row (b1208 U-30, BUILD_SPEC §5.3), for every kind of problem: a customer's
 * answer (CUSTOMER_PROBLEM), "Customer had none" (CUSTOMER_HAD_NONE) and a visit that ended without the
 * customer's answer (CUSTOMER_NO_ANSWER). The page only renders them. No React or HTTP here, so the rules are
 * unit-tested on their own (`__tests__/b1208-rows.spec.ts`). A problem is a record only: nothing here moves money.
 */

/** A kind the server sends; a row without one is a customer problem (an older server). */
export function caseKindOf(problem: Pick<CaseDto, 'kind'>): string {
  return problem.kind ?? 'CUSTOMER_PROBLEM';
}

/**
 * The Problem column's chip (U-29): a customer problem shows its answer; a no-answer problem the answer chip
 * "Not confirmed"; "Customer had none" its own amber chip; a kind this website doesn't know shows "Unknown".
 */
export type ProblemChipValue =
  | { kind: 'answer'; value: AnswerChipValue }
  | { kind: 'problem'; value: 'CUSTOMER_HAD_NONE' }
  | { kind: 'unknown'; value: string };

export function problemChipOf(problem: Pick<CaseDto, 'kind' | 'answer'>): ProblemChipValue | null {
  const kind = caseKindOf(problem);
  switch (kind) {
    case 'CUSTOMER_PROBLEM':
      return problem.answer ? { kind: 'answer', value: problem.answer } : null;
    case 'CUSTOMER_HAD_NONE':
      return { kind: 'problem', value: 'CUSTOMER_HAD_NONE' };
    case 'CUSTOMER_NO_ANSWER':
      return { kind: 'answer', value: 'UNCONFIRMED' };
    default:
      return { kind: 'unknown', value: kind };
  }
}

/** The Details cell: the words, and whether they are the customer's own (shown in quotes, two lines at most). */
export interface ProblemDetails {
  text: string;
  /** The customer's note: the page styles it as a quote. */
  quoted: boolean;
}

/** "Kashif finished without answer", "No answer by trip end" or "No answer, link expired". */
function noAnswerWords(noAnswer: NonNullable<CaseDto['noAnswer']>): string {
  const t = i18n.t;
  switch (noAnswer.source) {
    case 'DRIVER':
      return noAnswer.driverName?.trim()
        ? t('problems:details.noAnswer.DRIVER', { driver: noAnswer.driverName.trim() })
        : t('problems:details.noAnswer.DRIVER_UNNAMED');
    case 'TRIP_FINISHED':
      return t('problems:details.noAnswer.TRIP_FINISHED');
    case 'LINK_EXPIRED':
      return t('problems:details.noAnswer.LINK_EXPIRED');
    default:
      return t('problems:noNote');
  }
}

/** How an answer came, after "·" ("WhatsApp link", "text link", "text reply"); null for the order's own link. */
export function answerChannelWords(source: string | null | undefined): string | null {
  switch (source) {
    case 'LINK_SHARED':
    case 'LINK_SMS':
    case 'SMS_REPLY':
      return i18n.t(`orders:answer.via.${source}`);
    default:
      return null;
  }
}

/**
 * The Details (U-30 table): a customer problem's note in quotes (or "—"); "Took back 1 of 3 · Kashif"; how a
 * no-answer problem opened, plus " · Answered later: Not received · WhatsApp link" once an answer came after it.
 */
export function problemDetails(problem: CaseDto): ProblemDetails {
  const t = i18n.t;
  switch (caseKindOf(problem)) {
    case 'CUSTOMER_PROBLEM':
      return problem.comment ? { text: t('problems:quoted', { note: problem.comment }), quoted: true } : { text: t('problems:noNote'), quoted: false };
    case 'CUSTOMER_HAD_NONE': {
      const back = problem.takeBack;
      if (!back) return { text: t('problems:noNote'), quoted: false };
      const driver = back.driverName?.trim();
      return {
        text: driver
          ? t('problems:details.hadNone', { taken: back.taken, expected: back.expected, driver })
          : t('problems:details.hadNoneUnnamed', { taken: back.taken, expected: back.expected }),
        quoted: false,
      };
    }
    case 'CUSTOMER_NO_ANSWER': {
      if (!problem.noAnswer) return { text: t('problems:noNote'), quoted: false };
      const line = noAnswerWords(problem.noAnswer);
      if (!problem.answer) return { text: line, quoted: false };
      const answer = t(`problems:details.answer.${problem.answer}`);
      const via = answerChannelWords(problem.answeredBy?.source);
      return {
        text: via ? t('problems:details.answeredLaterVia', { line, answer, via }) : t('problems:details.answeredLater', { line, answer }),
        quoted: false,
      };
    }
    default:
      return { text: t('problems:noNote'), quoted: false };
  }
}

/**
 * The Customer column's muted second line (U-30), from who answered: "Other person: Ali · +92 301 2345678" or
 * "Second number"; nothing for the customer's own number or the order's own link.
 */
export function customerLine(problem: Pick<CaseDto, 'answeredBy'>): string | null {
  const by = problem.answeredBy;
  if (!by) return null;
  if (by.kind === 'SECOND') return i18n.t('problems:customer.second');
  if (by.kind !== 'OTHER') return null;
  const phone = formatPhone(by.phoneE164);
  const name = by.name?.trim();
  return name ? i18n.t('problems:customer.other', { name, phone }) : i18n.t('problems:customer.otherUnnamed', { phone });
}

/** Everything a row shows besides the wait, the order number and the action. */
export interface ProblemRow {
  chip: ProblemChipValue | null;
  details: ProblemDetails;
  customer: string;
  customerLine: string | null;
}

export function problemRow(problem: CaseDto): ProblemRow {
  return {
    chip: problemChipOf(problem),
    details: problemDetails(problem),
    customer: problem.customerName,
    customerLine: customerLine(problem),
  };
}
