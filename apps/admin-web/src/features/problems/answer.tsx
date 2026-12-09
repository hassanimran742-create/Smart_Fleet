import type { AnswerChipValue, CaseDto } from '@smartfleet/shared-types';
import { deriveAnswerChip, type AnswerChipInput } from '@smartfleet/shared-utils';
import { StatusChip } from '../../ui';
import { answeredByOther, showsOtherPerson } from './answerChip';
import { problemChipOf } from './rows';

/** What the customer's answer chip can say: an answer, where the link stands, or "Not confirmed" (b1208). */
export type AnswerValue = AnswerChipValue;

/**
 * The chip value of a confirmation (`OrderDto.confirmation`, a `ConfirmationView`), by the one rule of every app
 * (b1208 U-29, `deriveAnswerChip`): the answer once answered; "Not confirmed" when the step closed without an
 * answer and its problem is open; else where the link stands. Null when there is nothing to show.
 */
export function answerValue(confirmation: AnswerChipInput | null | undefined): AnswerValue | null {
  return deriveAnswerChip(confirmation);
}

/**
 * The customer's answer as its own chip (rulebook §4.1: never the order's status): "Customer: not
 * received", "Waiting for customer". The kit's `answer` kind carries the tones of settled point G07-23
 * (kept by the lead on 2026-10-23): all received green; partly received and a note amber with the
 * warning icon (not the clock, which means waiting); not received red; waiting the amber clock; no
 * answer grey; b1208 "Not confirmed" red with the alert icon. b1208 review (owner rule 7): `byOther`, an answer
 * another person gave, adds the grey "Other person" chip right after it (`showsOtherPerson`), as the apps do.
 */
export function AnswerChip({ value, byOther, className }: { value: AnswerValue; byOther?: boolean; className?: string }) {
  const answer = <StatusChip kind="answer" value={value} className={className} />;
  if (!showsOtherPerson(value, byOther)) return answer;
  return (
    <>
      {answer} <StatusChip kind="answeredBy" value="OTHER" />
    </>
  );
}

/**
 * The Problem column's chip (b1208 U-29, U-30): a customer problem's answer (with "Other person" after it when
 * another person gave it, owner rule 7), "Not confirmed" for a visit that ended without the customer's answer,
 * "Customer had none" (amber, the warning sign), or "Unknown" for a kind this website doesn't know yet.
 */
export function ProblemChip({ problem, className }: { problem: Pick<CaseDto, 'kind' | 'answer' | 'answeredBy'>; className?: string }) {
  const chip = problemChipOf(problem);
  if (!chip) return null;
  if (chip.kind === 'answer') return <AnswerChip value={chip.value} byOther={answeredByOther(problem.answeredBy)} className={className} />;
  if (chip.kind === 'problem') return <StatusChip kind="problem" value={chip.value} className={className} />;
  return <StatusChip kind="problem" value={chip.value} className={className} />;
}
