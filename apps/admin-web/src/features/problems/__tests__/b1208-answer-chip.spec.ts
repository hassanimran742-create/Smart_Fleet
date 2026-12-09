import { describe, expect, it, jest } from '@jest/globals';
import type { AnswerChipValue, CaseDto, OrderConfirmationSummary } from '@smartfleet/shared-types';
import i18n from '../../../i18n';
import { findAll, type El } from '../../../test/miniReact';
import { iconOf, toneOf } from '../../../ui/statusTones';
import { AnswerChip, ProblemChip } from '../answer';
import { answeredByOther, boardAnswerOf, showsOtherPerson } from '../answerChip';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());
// The kit's chip is a stand-in: the test reads the kind and value the answer chip gives it.
jest.mock('../../../ui', () => ({ StatusChip: function StatusChip() { return null; } }));

/**
 * The b1208 review's fix RV-OWN-4 (owner rule 7: answers from someone other than the customer are labelled
 * "confirmed by other person"), the website's part: the orders board reads the list's `byOther`, and every answer
 * chip of another person's answer is followed by the grey "Other person" chip, the same word and look as the shop
 * and driver apps (FX-MOBILE: `stages.byOther`), within the 3-word chip budget (UX_PRINCIPLES §6). The reviewer's
 * probe (`zz-rv5-own4-list-label.spec.ts`) found the website's board reading only the plain answer.
 */

const ui = jest.requireMock('../../../ui') as { StatusChip: unknown };

/** The words a `<StatusChip kind value />` shows. */
const words = (kind: string, value: string): string => i18n.t(`status:${kind}.${value}` as never) as string;
/** The chips an answer chip renders, as [kind, value] pairs. */
const chipsOf = (node: unknown) => findAll(node, (el) => el.type === ui.StatusChip).map((el) => [el.props.kind, el.props.value]);

const summary = (over: Partial<OrderConfirmationSummary>): OrderConfirmationSummary => ({
  status: 'ANSWERED',
  response: 'YES',
  caseOpen: false,
  noAnswer: false,
  byOther: false,
  ...over,
});

describe('RV-OWN-4 another person\'s answer is labelled on the board and on every answer chip', () => {
  it('CNF-062 RV-OWN-4 the board: another person\'s "All received" gets "Other person" after "Customer: all received"; the customer\'s own does not', () => {
    const neighbour = boardAnswerOf(summary({ byOther: true }));
    expect(neighbour).toEqual({ value: 'YES', byOther: true });
    expect(chipsOf(AnswerChip(neighbour!))).toEqual([
      ['answer', 'YES'],
      ['answeredBy', 'OTHER'],
    ]);
    expect(words('answeredBy', 'OTHER')).toBe('Other person');

    const own = boardAnswerOf(summary({ byOther: false }));
    expect(own).toEqual({ value: 'YES', byOther: false });
    expect(chipsOf(AnswerChip(own!))).toEqual([['answer', 'YES']]);
    expect(words('answer', 'YES')).toBe('Customer: all received');
    // An older server without the flag: the customer's chip alone, as before.
    expect(boardAnswerOf({ status: 'ANSWERED', response: 'NO', caseOpen: true })).toEqual({ value: 'NO', byOther: false });
    expect(boardAnswerOf(null)).toBeNull();
  });

  it('CNF-062 RV-OWN-4 every answer another person gives keeps its own chip and gets the grey "Other person" chip (2 words, as in the apps)', () => {
    const answers: AnswerChipValue[] = ['YES', 'PARTLY', 'NO', 'OTHER'];
    for (const value of answers) {
      expect(showsOtherPerson(value, true)).toBe(true);
      expect(showsOtherPerson(value, false)).toBe(false);
      expect(chipsOf(AnswerChip({ value, byOther: true }))).toEqual([
        ['answer', value],
        ['answeredBy', 'OTHER'],
      ]);
    }
    // Grey with the neutral icon: a plain fact, no new colour; within the status chip budget of 3 words.
    expect(toneOf('answeredBy', 'OTHER')).toBe('neutral');
    expect(iconOf('answeredBy', 'OTHER')).toBeUndefined();
    expect(words('answeredBy', 'OTHER').split(/\s+/)).toHaveLength(2);
  });

  it('CNF-062 RV-OWN-4 where the link stands is never "Other person": waiting, no answer and "Not confirmed" stay alone', () => {
    for (const value of ['PENDING', 'EXPIRED', 'UNCONFIRMED'] as AnswerChipValue[]) {
      expect(showsOtherPerson(value, true)).toBe(false);
      expect(chipsOf(AnswerChip({ value, byOther: true }))).toEqual([['answer', value]]);
    }
    expect(words('answer', 'UNCONFIRMED')).toBe('Not confirmed');
    expect(boardAnswerOf(summary({ status: 'EXPIRED', response: null, noAnswer: true, caseOpen: true, byOther: false }))).toEqual({
      value: 'UNCONFIRMED',
      byOther: false,
    });
  });

  it('CNF-062 RV-OWN-4 the drawer and Customer problems read who answered: an other person\'s answer chip is followed by "Other person"', () => {
    expect(answeredByOther({ kind: 'OTHER' })).toBe(true);
    expect(answeredByOther({ kind: 'MAIN' })).toBe(false);
    expect(answeredByOther({ kind: 'SECOND' })).toBe(false);
    expect(answeredByOther({ kind: null })).toBe(false);
    expect(answeredByOther(null)).toBe(false);

    const problem: Pick<CaseDto, 'kind' | 'answer' | 'answeredBy'> = {
      kind: 'CUSTOMER_PROBLEM',
      answer: 'NO',
      answeredBy: { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SHARED' },
    };
    const row = ProblemChip({ problem }) as unknown as El;
    expect(row.props).toMatchObject({ value: 'NO', byOther: true });
    expect(chipsOf((row.type as typeof AnswerChip)(row.props as Parameters<typeof AnswerChip>[0]))).toEqual([
      ['answer', 'NO'],
      ['answeredBy', 'OTHER'],
    ]);
    // A no-answer problem stays "Not confirmed" alone, whoever answered later.
    const later = ProblemChip({ problem: { ...problem, kind: 'CUSTOMER_NO_ANSWER' } }) as unknown as El;
    expect(later.props).toMatchObject({ value: 'UNCONFIRMED' });
    expect(chipsOf((later.type as typeof AnswerChip)(later.props as Parameters<typeof AnswerChip>[0]))).toEqual([['answer', 'UNCONFIRMED']]);
  });
});
