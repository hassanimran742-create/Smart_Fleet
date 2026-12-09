import { describe, expect, it, jest } from '@jest/globals';
import i18n from '../../../i18n';
import { waitingForProof } from '../words';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

describe('TOP-038 the office sees a top-up without its screenshot, and approving waits for it', () => {
  it('TOP-038 a request being checked without the shop\'s screenshot waits; any other request doesn\'t', () => {
    expect(waitingForProof({ status: 'PENDING', needsProof: true })).toBe(true);
    expect(waitingForProof({ status: 'PENDING', needsProof: false })).toBe(false);
    // Decided requests never wait, and an older server sends no needsProof.
    expect(waitingForProof({ status: 'SUCCESS', needsProof: true })).toBe(false);
    expect(waitingForProof({ status: 'REJECTED', needsProof: true })).toBe(false);
    expect(waitingForProof({ status: 'PENDING' })).toBe(false);
  });

  it('TOP-038 the words: "No screenshot" on the row, the drawer waits and says why', () => {
    expect(i18n.t('topups:table.noScreenshot')).toBe('No screenshot');
    expect(i18n.t('topups:drawer.waiting.short')).toBe('Waiting for the screenshot');
    expect(i18n.t('topups:drawer.waiting.body', { distributor: 'Ahmed Gas' })).toBe('Approve once Ahmed Gas adds the payment screenshot.');
    expect(i18n.t('errors:TOPUP_PROOF_REQUIRED')).toBe("Waiting for the shop's screenshot.");
  });
});
