import { messageFor, toApiError } from '../../../api/errors';
import i18n from '../../../i18n';

/**
 * A send's own failure in words (UX_PRINCIPLES §5.1): a lost connection is "Not sent. Tap again."; anything else
 * is the catalogue's words for its code (b1208: "Resend link…", "Make a new link…", "Test text reply…").
 */
export function sendFailure(error: unknown): string {
  return toApiError(error).isNetwork ? i18n.t('orders:answer.notSent') : messageFor(error);
}
