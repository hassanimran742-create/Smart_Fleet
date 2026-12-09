/**
 * CAS-017 (b1208, U-29; the unit part, beside S2's `b1208/confirm/no-answer.e2e-spec.ts`): the answer chip after
 * "Finish without answer". One rule (`deriveAnswerChip`) for every app: every status × `noAnswer` × `caseOpen`.
 */
import { deriveAnswerChip, type ConfirmationResponseLike, type ConfirmationStatusLike } from '../answer-chip';

const STATUSES: ConfirmationStatusLike[] = ['PENDING', 'ANSWERED', 'EXPIRED', 'CANCELLED'];
const RESPONSES: Array<ConfirmationResponseLike | null> = ['YES', 'PARTLY', 'NO', 'OTHER', null];

describe('CAS-017 "Finish without answer" opens one "Not confirmed" problem for the shop and the office (the chip)', () => {
  it('CAS-017 every status × noAnswer × caseOpen gives one chip', () => {
    for (const status of STATUSES) {
      for (const noAnswer of [false, true, undefined, null, {}]) {
        for (const caseOpen of [false, true, undefined]) {
          for (const response of status === 'ANSWERED' ? RESPONSES : [null]) {
            const chip = deriveAnswerChip({ status, response, noAnswer, caseOpen });
            let expected: string;
            if (status === 'ANSWERED') expected = response ?? 'OTHER';
            else if (noAnswer && caseOpen) expected = 'UNCONFIRMED';
            else expected = status;
            expect({ status, response, noAnswer, caseOpen, chip }).toEqual({ status, response, noAnswer, caseOpen, chip: expected });
          }
        }
      }
    }
  });

  it('CAS-017 an answer wins over an open no-answer problem; the problem alone reads "Not confirmed"', () => {
    expect(deriveAnswerChip({ status: 'ANSWERED', response: 'YES', noAnswer: true, caseOpen: true })).toBe('YES');
    expect(deriveAnswerChip({ status: 'EXPIRED', response: null, noAnswer: true, caseOpen: true })).toBe('UNCONFIRMED');
    expect(deriveAnswerChip({ status: 'PENDING', response: null, noAnswer: { at: '2026-12-08T10:00:00Z' }, caseOpen: true })).toBe('UNCONFIRMED');
    // The office closed the problem with a note: back to the link's own state.
    expect(deriveAnswerChip({ status: 'EXPIRED', response: null, noAnswer: true, caseOpen: false })).toBe('EXPIRED');
    expect(deriveAnswerChip({ status: 'PENDING', response: null })).toBe('PENDING');
  });

  it('CAS-017 nothing to show without a confirmation', () => {
    expect(deriveAnswerChip(null)).toBeNull();
    expect(deriveAnswerChip(undefined)).toBeNull();
    expect(deriveAnswerChip({ status: 'UNKNOWN' as ConfirmationStatusLike, response: null })).toBeNull();
  });
});
