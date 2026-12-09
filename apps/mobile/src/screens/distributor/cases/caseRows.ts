import type { TFunction } from 'i18next';
import { CASE_KINDS, CONFIRMATION_NO_ANSWER_SOURCES, type CaseDto, type CaseKind, type ConfirmationNoAnswerSource } from '@smartfleet/shared-types';
import type { AnswerChipState, ProblemChipKind } from '../../../ui/statusTables';

/**
 * b1208 (changes 3, 4, 7; BUILD_SPEC U-20, U-30): the words of a row of S15 Customer problems, for every kind of
 * problem the shop sees (`GET /alerts/mine?type=CASES`). Plain logic over the shared types, so the API's unit
 * tests can load it; `CasesScreen.tsx` only renders it.
 *
 * | Kind | Grey line | Chip |
 * |---|---|---|
 * | Customer problem (and a row from an older server, which has no `kind`) | "AG-0142 · “Nothing came”" | the answer |
 * | Customer had none | "AG-0142 · Took back 1 of 3" | "Customer had none" |
 * | No answer | "AG-0142 · Finished without answer" / "… No answer by trip end" / "… No answer, link expired" | "Not confirmed" |
 *
 * An answer from another person adds "Other person: Ali". A kind or source this build doesn't know shows the
 * order number and the neutral "Updating…" chip.
 */

export type CaseChip =
  | { kind: 'answer'; value: AnswerChipState }
  | { kind: 'problem'; value: ProblemChipKind }
  /** A kind, source or answer this build doesn't know: the grey "Updating…". */
  | { kind: 'unknown' };

export interface CaseRow {
  /** The customer's name. */
  title: string;
  subtitle: string;
  chip: CaseChip;
  /** "Other person: Ali": the answer came from another person. */
  other: string | null;
}

const ANSWERS: ReadonlySet<string> = new Set(['YES', 'PARTLY', 'NO', 'OTHER']);

function kindOf(item: Pick<CaseDto, 'kind'>): CaseKind | null {
  const kind = item.kind ?? 'CUSTOMER_PROBLEM';
  return (CASE_KINDS as readonly string[]).includes(kind) ? kind : null;
}

function sourceOf(item: Pick<CaseDto, 'noAnswer'>): ConfirmationNoAnswerSource | null {
  const source = item.noAnswer?.source;
  return source && (CONFIRMATION_NO_ANSWER_SOURCES as readonly string[]).includes(source) ? source : null;
}

export function caseRowOf(item: CaseDto, t: TFunction): CaseRow {
  const shortCode = item.order.shortCode;
  const title = t('home.cases.row', { customer: item.customerName });
  // b1208 review (SRV-5): another person the shop never saved (e.g. the customer's old number) has no name: the
  // row still says "Other person" (owner rule 7), with the lists' word.
  const otherName = item.answeredBy?.name?.trim();
  const other = item.answeredBy?.kind !== 'OTHER' ? null : otherName ? t('confirm.casesOther', { name: otherName }) : t('stages.byOther');
  const kind = kindOf(item);

  if (kind === 'CUSTOMER_HAD_NONE') {
    const back = item.takeBack;
    return {
      title,
      subtitle: back ? t('home.cases.hadNoneSub', { shortCode, taken: back.taken, expected: back.expected }) : shortCode,
      chip: { kind: 'problem', value: 'CUSTOMER_HAD_NONE' },
      other,
    };
  }
  if (kind === 'CUSTOMER_NO_ANSWER') {
    const source = sourceOf(item);
    return source
      ? { title, subtitle: t(`home.cases.noAnswer.${source}`, { shortCode }), chip: { kind: 'problem', value: 'CUSTOMER_NO_ANSWER' }, other }
      : { title, subtitle: shortCode, chip: { kind: 'unknown' }, other };
  }
  if (kind === 'CUSTOMER_PROBLEM') {
    const comment = item.comment?.trim();
    return {
      title,
      subtitle: comment ? t('home.cases.sub', { shortCode, comment }) : shortCode,
      chip: item.answer && ANSWERS.has(item.answer) ? { kind: 'answer', value: item.answer } : { kind: 'unknown' },
      other,
    };
  }
  return { title, subtitle: shortCode, chip: { kind: 'unknown' }, other };
}
