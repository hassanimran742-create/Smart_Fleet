/**
 * b1208 (changes 5–6, confirm §2.5, U-21): the words a link travels in.
 *
 * - `shareMessage(snapshot, link)`: template v1 (CUSTOMER_PAGE §9), for WhatsApp, a copied link and every share.
 *   It never fails: a link host far longer than the pilot's gets the plain sentence without the help part.
 * - `smsMessage(snapshot, link, { replies })`: the text the server sends. With replies offered, template v2 with
 *   the numbered-reply line (its short form for a short delivery: "2 of 3 cylinders delivered. Did you get them?");
 *   else v1. Throws when it can't fit (the caller answers 503 or queues nothing).
 */
import type { ConfirmationSnapshot } from '@smartfleet/shared-types';
import { formatPkPhone } from '@smartfleet/shared-utils';
import { renderSms, smsShopName, type RenderedSms } from '../messaging/sms-text';
import { DELIVERY_CONFIRM_TEMPLATE } from '../messaging/messaging.contract';
import { snapshotCounts } from './confirmation-snapshot';

function helpPhone(snapshot: ConfirmationSnapshot): string {
  return snapshot.shop.phoneE164 ? formatPkPhone(snapshot.shop.phoneE164, 'compact') : '';
}

/** The v1 text with `link` (a WhatsApp send, a copied link, a share). Never throws. */
export function shareMessage(snapshot: ConfirmationSnapshot, link: string): RenderedSms {
  try {
    return renderSms({ shop: snapshot.shop.name, orderNo: snapshot.orderNo, link, phone: helpPhone(snapshot) });
  } catch {
    const shop = smsShopName(snapshot.shop.name);
    return {
      text: `${shop}: Order ${snapshot.orderNo} delivered. Did you get it? Tap ${link}`,
      templateKey: DELIVERY_CONFIRM_TEMPLATE,
      params: { shop, orderNo: snapshot.orderNo, link, phone: '' },
      helpDropped: true,
    };
  }
}

/** The text the server sends with `link`: v2 while replies are offered (short form when short), else v1. Throws when it can't fit. */
export function smsMessage(snapshot: ConfirmationSnapshot, link: string, options: { replies: boolean }): RenderedSms {
  const counts = options.replies ? snapshotCounts(snapshot) : null;
  return renderSms(
    {
      shop: snapshot.shop.name,
      orderNo: snapshot.orderNo,
      link,
      phone: helpPhone(snapshot),
      ...(counts ? { given: counts.given, ordered: counts.ordered } : {}),
    },
    { replies: options.replies },
  );
}
