/**
 * The SMS text of a confirmation link (CUSTOMER_PAGE §9), English, GSM-7 basic set.
 *
 * - `sms.deliveryConfirm.v1`, one segment of at most 160 characters: every WhatsApp and app share, and texts
 *   while replies are off.
 *
 *     renderSms({ shop: 'Ali Gas', orderNo: 'AG-0142', link: 'https://smartfleetpk.com/c/…', phone: '03211234567' })
 *     // 'Ali Gas: Order AG-0142 delivered. Did you get it? Tap https://smartfleetpk.com/c/… Help: 03211234567'
 *
 * - b1208 (change 5) `sms.deliveryConfirm.v2`, at most two segments (306), for texts the server sends while
 *   replies are offered: the owner's numbered-reply line between the question and the link.
 *
 *     renderSms({ ...parts }, { replies: true })
 *     // 'Ali Gas: Order AG-0142 delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received,
 *     //  4 Other problem. Or tap https://smartfleetpk.com/c/… Help: 03211234567'
 *
 *   A short delivery (Σ given < Σ ordered) names the count, so "All received" means "everything that was
 *   delivered" (BUILD_SPEC §5.4): 'Ali Gas: Order AG-0142: 2 of 3 cylinders delivered. Did you get them? Reply 1 …'.
 */
import { CONFIRM_PAGE_EN } from '../confirmation/page/messages.en';
import { DELIVERY_CONFIRM_TEMPLATE, DELIVERY_CONFIRM_TEMPLATE_V2, type MessageTemplateKey } from './messaging.contract';

/** The longest SMS of template v1: one GSM-7 segment. */
export const SMS_MAX_LENGTH = 160;
/** b1208: the longest SMS of template v2: two concatenated GSM-7 segments of 153. */
export const SMS_MAX_LENGTH_TWO_PART = 306;
/** The longest shop name the text carries (the page shows the full business name). */
export const SMS_SHOP_MAX = 20;
/** The name used when nothing GSM-safe is left of the shop's name (an Urdu-only name). */
export const SMS_SHOP_FALLBACK = 'Smart Fleet';

/**
 * b1208 (change 5): the reply line of the v2 text, built from the page's own answer labels so the text, the page
 * and the reply parser can't drift: "Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem."
 */
export const SMS_REPLY_LINE = `Reply 1 ${CONFIRM_PAGE_EN['answer.YES']}, 2 ${CONFIRM_PAGE_EN['answer.PARTLY']}, 3 ${CONFIRM_PAGE_EN['answer.NO']}, 4 ${CONFIRM_PAGE_EN['answer.OTHER']}.`;

/**
 * The GSM 03.38 basic character set (no escape and no extension table: `{ } [ ] ~ \ | ^ €` cost two
 * characters each and are not allowed).
 */
const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);

/** True when every character of `text` is in the GSM-7 basic set. */
export function isGsm7Basic(text: string): boolean {
  for (const ch of text) if (!GSM7_BASIC.has(ch)) return false;
  return true;
}

/**
 * A business name made SMS-safe (CUSTOMER_PAGE §9 `smsShopName`): accents decomposed and their marks
 * dropped; ’ ‘ → ', – — → -, … → ..., other spaces → space; “ ” removed; only A–Z, a–z, 0–9, space and
 * `. , - & ' ( ) ! ? /` kept; spaces collapsed, trimmed, cut to 20, trimmed. Nothing left (an
 * Urdu-only name) gives "Smart Fleet".
 */
export function smsShopName(name: string): string {
  const cleaned = (typeof name === 'string' ? name : '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g, ' ')
    .replace(/[\u201c\u201d]/g, '')
    .replace(/[^A-Za-z0-9 .,\-&'()!?/]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  const cut = cleaned.slice(0, SMS_SHOP_MAX).trim();
  return cut === '' ? SMS_SHOP_FALLBACK : cut;
}

export interface SmsParts {
  /** The business name as stored; it is made GSM-safe here. */
  shop: string;
  /** The order's short code, for example "AG-0142". */
  orderNo: string;
  /** The full link, `https://<link host>/c/<token>`. */
  link: string;
  /** The shop's phone in compact form ("03211234567"), or '' when it has none. */
  phone: string;
  /**
   * b1208: the cylinders given and ordered (from the snapshot). With replies, a short delivery (given < ordered)
   * uses the v2 short form, which names the count; v1 never shows them (its page lists "2 of 3 × 11.8 kg").
   */
  given?: number;
  ordered?: number;
}

export interface RenderOptions {
  /** b1208: replies are offered (`confirmation.smsReplies.enabled` and a provider that takes them): template v2. */
  replies?: boolean;
}

export interface RenderedSms {
  text: string;
  /** b1208: `sms.deliveryConfirm.v1`, or `sms.deliveryConfirm.v2` with the reply line. */
  templateKey: MessageTemplateKey;
  /**
   * The template parameters as sent (`shop` is the GSM-safe, possibly shortened name). b1208: `given` and
   * `ordered` only for a short delivery's v2 text.
   */
  params: { shop: string; orderNo: string; link: string; phone: string; given?: string; ordered?: string };
  /** True when " Help: {phone}" was dropped to fit. */
  helpDropped: boolean;
}

/** True when the parts describe a short delivery: fewer given than ordered, both known. */
function shortCount(parts: SmsParts): { given: number; ordered: number } | null {
  const given = parts.given;
  const ordered = parts.ordered;
  if (typeof given !== 'number' || typeof ordered !== 'number') return null;
  if (!Number.isInteger(given) || !Number.isInteger(ordered) || given < 0 || ordered <= 0 || given >= ordered) return null;
  return { given, ordered };
}

function compose(shop: string, parts: SmsParts, phone: string | null, replies: boolean, short: { given: number; ordered: number } | null): string {
  const help = phone ? ` Help: ${phone}` : '';
  if (!replies) return `${shop}: Order ${parts.orderNo} delivered. Did you get it? Tap ${parts.link}${help}`;
  const head = short
    ? `${shop}: Order ${parts.orderNo}: ${short.given} of ${short.ordered} cylinders delivered. Did you get them?`
    : `${shop}: Order ${parts.orderNo} delivered. Did you get it?`;
  return `${head} ${SMS_REPLY_LINE} Or tap ${parts.link}${help}`;
}

/**
 * Renders the confirmation text: v1 by default, v2 with `{ replies: true }` (its short form for a short delivery).
 * When it is too long it drops " Help: {phone}" first, then shortens the shop name; the link always stays whole and
 * nothing follows it except " Help: …" or the end of the text. Throws when the result is still over the limit
 * (160 for v1, 306 for v2) or leaves the GSM-7 basic set (a link host far longer than the pilot's).
 */
export function renderSms(parts: SmsParts, options: RenderOptions = {}): RenderedSms {
  const replies = options.replies === true;
  const max = replies ? SMS_MAX_LENGTH_TWO_PART : SMS_MAX_LENGTH;
  const short = replies ? shortCount(parts) : null;
  const phone = parts.phone.trim();
  let shop = smsShopName(parts.shop);
  let helpDropped = false;
  let text = compose(shop, parts, phone || null, replies, short);
  if (text.length > max && phone) {
    helpDropped = true;
    text = compose(shop, parts, null, replies, short);
  }
  if (text.length > max) {
    const over = text.length - max;
    const shorter = shop.slice(0, Math.max(0, shop.length - over)).trim();
    shop = shorter === '' ? shop.slice(0, 1) : shorter;
    text = compose(shop, parts, null, replies, short);
  }
  if (text.length > max) throw new Error(`the confirmation SMS is ${text.length} characters (at most ${max})`);
  if (!isGsm7Basic(text)) throw new Error('the confirmation SMS leaves the GSM-7 basic set');
  const params: RenderedSms['params'] = { shop, orderNo: parts.orderNo, link: parts.link, phone: helpDropped ? '' : phone };
  if (short) {
    params.given = String(short.given);
    params.ordered = String(short.ordered);
  }
  return { text, templateKey: replies ? DELIVERY_CONFIRM_TEMPLATE_V2 : DELIVERY_CONFIRM_TEMPLATE, params, helpDropped };
}

/**
 * The text as the message log keeps it (`outbound_messages.body_redacted`): the link token replaced by
 * `[link]`, so no live link is ever stored (CUSTOMER_PAGE §8, §12).
 */
export function redactLinkToken(text: string, token: string): string {
  return token ? text.split(token).join('[link]') : text;
}
