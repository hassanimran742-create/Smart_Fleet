import { describe, expect, it, jest } from '@jest/globals';
import type { CaseDto } from '@smartfleet/shared-types';
import i18n from '../../../i18n';
import { caseKindOf, customerLine, problemChipOf, problemDetails, problemRow } from '../rows';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

function problem(over: Partial<CaseDto>): CaseDto {
  return {
    id: 'a1',
    status: 'OPEN',
    kind: 'CUSTOMER_PROBLEM',
    order: { id: 'o1', shortCode: 'AG-0142' },
    answer: 'NO',
    comment: 'Only one came',
    takeBack: null,
    noAnswer: null,
    answeredBy: null,
    autoResolved: null,
    customerName: 'Sana',
    distributor: { id: 'd1', businessName: 'Ahmed Gas' },
    openedAt: '2026-12-09T10:00:00.000Z',
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    allowedActions: ['RESOLVE'],
    ...over,
  };
}

describe('CAS-020 the office\'s problem list shows every kind of problem, each with its chip and details', () => {
  it('CAS-020 a customer\'s answer keeps its answer chip and the note in quotes (or "—")', () => {
    expect(problemChipOf(problem({}))).toEqual({ kind: 'answer', value: 'NO' });
    expect(problemDetails(problem({}))).toEqual({ text: '“Only one came”', quoted: true });
    expect(problemDetails(problem({ comment: null }))).toEqual({ text: '—', quoted: false });
    // An older server sends no kind: a customer problem.
    expect(caseKindOf({})).toBe('CUSTOMER_PROBLEM');
    expect(problemChipOf(problem({ kind: undefined, answer: 'PARTLY' }))).toEqual({ kind: 'answer', value: 'PARTLY' });
  });

  it('CAS-020 "Customer had none": its amber chip and "Took back 1 of 3 · Kashif"', () => {
    const hadNone = problem({ kind: 'CUSTOMER_HAD_NONE', answer: null, comment: null, takeBack: { expected: 3, taken: 1, driverName: 'Kashif' } });
    expect(problemChipOf(hadNone)).toEqual({ kind: 'problem', value: 'CUSTOMER_HAD_NONE' });
    expect(i18n.t('status:problem.CUSTOMER_HAD_NONE')).toBe('Customer had none');
    expect(problemDetails(hadNone).text).toBe('Took back 1 of 3 · Kashif');
    expect(problemDetails({ ...hadNone, takeBack: { expected: 2, taken: 0, driverName: '' } }).text).toBe('Took back 0 of 2');
  });

  it('CAS-020 no answer: "Not confirmed", how it opened, incl. "No answer, link expired", and an answer that came later with its channel', () => {
    const noAnswer = (source: 'DRIVER' | 'TRIP_FINISHED' | 'LINK_EXPIRED', over: Partial<CaseDto> = {}) =>
      problem({ kind: 'CUSTOMER_NO_ANSWER', answer: null, comment: null, noAnswer: { source, driverName: 'Kashif' }, ...over });
    expect(problemChipOf(noAnswer('DRIVER'))).toEqual({ kind: 'answer', value: 'UNCONFIRMED' });
    expect(i18n.t('status:answer.UNCONFIRMED')).toBe('Not confirmed');
    expect(problemDetails(noAnswer('DRIVER')).text).toBe('Kashif finished without answer');
    expect(problemDetails(noAnswer('TRIP_FINISHED')).text).toBe('No answer by trip end');
    expect(problemDetails(noAnswer('LINK_EXPIRED')).text).toBe('No answer, link expired');
    expect(
      problemDetails(noAnswer('DRIVER', { answer: 'NO', answeredBy: { kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'LINK_SHARED' } })).text,
    ).toBe('Kashif finished without answer · Answered later: Not received · WhatsApp link');
    expect(
      problemDetails(noAnswer('TRIP_FINISHED', { answer: 'OTHER', answeredBy: { kind: null, name: null, phoneE164: null, source: 'LINK' } })).text,
    ).toBe('No answer by trip end · Answered later: Other problem');
    expect(problemDetails(noAnswer('DRIVER', { noAnswer: { source: 'DRIVER', driverName: null } })).text).toBe('Finished without answer');
  });

  it('CAS-020 a kind this website doesn\'t know yet shows "Unknown" and "—", never a code', () => {
    const later = problem({ kind: 'SOMETHING_NEW' as CaseDto['kind'], answer: null, comment: null });
    expect(problemChipOf(later)).toEqual({ kind: 'unknown', value: 'SOMETHING_NEW' });
    expect(problemDetails(later).text).toBe('—');
  });

  it('CAS-020 the Customer column names an other person\'s or the second number\'s answer (CAS-021)', () => {
    expect(customerLine(problem({ answeredBy: { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'SMS_REPLY' } }))).toBe(
      'Other person: Ali · +92 301 2345678',
    );
    expect(customerLine(problem({ answeredBy: { kind: 'SECOND', name: 'Sana', phoneE164: '+923217654321', source: 'LINK_SMS' } }))).toBe('Second number');
    expect(customerLine(problem({ answeredBy: { kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'LINK' } }))).toBeNull();
    expect(customerLine(problem({ answeredBy: null }))).toBeNull();
    expect(problemRow(problem({})).customer).toBe('Sana');
  });

  it('CAS-020 the columns read Problem and Details', () => {
    expect(i18n.t('problems:columns.problem')).toBe('Problem');
    expect(i18n.t('problems:columns.details')).toBe('Details');
  });
});
