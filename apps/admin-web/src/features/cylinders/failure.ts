import { messageFor, toApiError } from '../../api/errors';
import i18n from '../../i18n';

/**
 * A save's own failure in words (UX_PRINCIPLES §5.1, BUILD_SPEC §5): a lost connection is "Not sent. Tap again.";
 * anything else is the catalogue's words for its code. Used by Add cylinders, the stamps drawer and the makers
 * (b1208 change 8). No React or HTTP here.
 */
export function saveFailure(error: unknown): string {
  return toApiError(error).isNetwork ? i18n.t('cylinders:notSent') : messageFor(error);
}
