import { describe, expect, it, jest } from '@jest/globals';
import type { AuditLogDto } from '@smartfleet/shared-types';
import { activityLine, activityTarget, areaOf } from '../sentences';

/**
 * b1208 review gate (SRV-5): the server now writes `confirmation.recipient_kind` `{ no, recipientId, from, to, at }`
 * when a number on a customer link counts by the customer's current numbers (the shop changed them while the link
 * was open). The Activity log says it in plain words, never "Confirmation recipient kind".
 */

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());
// The Activity helpers live beside the list component, whose API client reads `import.meta`: only the helpers load.
jest.mock('../../../api/client', () => ({ api: {} }));
jest.mock('../../../ui', () => {
  const list = jest.requireActual<typeof import('../../../ui/ActivityList')>('../../../ui/ActivityList');
  return { actionInWords: list.actionInWords, activityParams: list.activityParams, activityWhy: list.activityWhy };
});

function row(diff: Record<string, unknown>, over: Partial<AuditLogDto> = {}): AuditLogDto {
  return {
    id: 'a1',
    at: '2026-12-09T11:30:00.000Z',
    actor: { kind: 'USER', userId: 'u1', name: 'Kashif' },
    action: 'confirmation.recipient_kind',
    resourceType: 'Order',
    resourceId: 'order-1',
    distributorId: 'dist-1',
    reason: null,
    diff,
    ...over,
  };
}

describe('RV-SRV-5 The Activity log says in plain words when a number on a customer link counts by the customer\'s current numbers', () => {
  it('OFF-027 RV-SRV-5 an old main number\'s answer now counts as another person: the sentence names the order and both roles', () => {
    expect(activityLine(row({ no: 'AG-0142', recipientId: 'r1', from: 'MAIN', to: 'OTHER', at: 'ANSWER' }))).toBe(
      "The customer's numbers changed: on AG-0142, a number now counts as another person, not the customer's number",
    );
    expect(activityLine(row({ no: 'AG-0142', recipientId: 'r1', from: 'OTHER', to: 'SECOND', at: 'SEND' }))).toBe(
      "The customer's numbers changed: on AG-0142, a number now counts as the customer's second number, not another person",
    );
  });

  it('OFF-027 RV-SRV-5 without the order number it still reads as a sentence; a row missing its roles falls back to words, never a code', () => {
    expect(activityLine(row({ recipientId: 'r1', from: 'OTHER', to: 'MAIN', at: 'SEND' }))).toBe(
      "The customer's numbers changed: a number now counts as the customer's number",
    );
    const line = activityLine(row({ no: 'AG-0142' }));
    expect(line).not.toMatch(/\{\{|\$t\(|parts\.|MAIN|OTHER|SECOND|recipient_kind/);
  });

  it('OFF-027 RV-SRV-5 the row opens its order and sits under the "Orders" filter', () => {
    expect(activityTarget(row({ no: 'AG-0142', from: 'MAIN', to: 'OTHER' }))).toEqual({ kind: 'order', id: 'order-1' });
    expect(areaOf('confirmation.recipient_kind')).toBe('orders');
  });
});
