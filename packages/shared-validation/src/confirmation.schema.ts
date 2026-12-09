import { z } from 'zod';
import { optionalTextSchema, pageQuerySchema, phoneInputSchema, reasonSchema, textSchema, toWellFormedText, uuidSchema } from './common.schema';
import {
  CASE_LIST_TYPES,
  CASE_STATUSES,
  CONFIRM_SEND_CHANNELS,
  CONFIRMATION_RESPONSES,
  CONFIRMATION_SHARE_VIAS,
} from './internal/codes';

/**
 * [Inc 2] Confirmation and case bodies (API_CONTRACT §9.6-§9.7, CUSTOMER_PAGE §4). Unknown fields follow
 * the general body rule: they are dropped.
 */

/** `POST /orders/:id/confirmation/new-link` (Idempotency-Key) `{ send?: 'SMS' }`. */
export const newLinkSchema = z.object({
  send: z.literal('SMS').optional(),
});
export type NewLinkInput = z.infer<typeof newLinkSchema>;

/** `POST /orders/:id/confirmation/share` (Idempotency-Key) `{ via }`. */
export const shareSchema = z.object({
  via: z.enum(CONFIRMATION_SHARE_VIAS),
});
export type ShareInput = z.infer<typeof shareSchema>;

/** `POST /alerts/:id/resolve` (office) `{ note }`: trimmed, 5–300 characters. */
export const resolveCaseSchema = z.object({
  note: reasonSchema,
});
export type ResolveCaseInput = z.infer<typeof resolveCaseSchema>;

/**
 * `GET /alerts?type=CUSTOMER_PROBLEM&status=OPEN|RESOLVED&cursor&limit` (office): the cases as
 * `Page<CaseDto>`. `status` defaults to OPEN (oldest first; RESOLVED newest resolved first). Any other
 * `type`, or none, is the legacy array (`alertsQuerySchema`).
 * b1208 (U-20): `type` is one case kind, or CASES for every kind.
 */
export const casesQuerySchema = pageQuerySchema.extend({
  type: z.enum(CASE_LIST_TYPES),
  status: z.enum(CASE_STATUSES).default('OPEN'),
});
export type CasesQuery = z.infer<typeof casesQuerySchema>;

/**
 * `GET /alerts/mine?type&cursor&limit` (DISTRIBUTOR exact): the caller's OPEN cases, oldest first.
 * b1208: `type` is one case kind or CASES; absent → CUSTOMER_PROBLEM only (0.1.1 shop builds).
 */
export const myCasesQuerySchema = pageQuerySchema.extend({
  type: z.enum(CASE_LIST_TYPES).optional(),
});
export type MyCasesQuery = z.infer<typeof myCasesQuerySchema>;

/**
 * b1208: who should get the link (`POST /orders/:id/confirmation/recipients`, the send's `recipient`). The
 * server decides the kind from the number (NEW with the main number → MAIN).
 */
export const confirmationRecipientSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('MAIN') }),
  z.object({ kind: z.literal('SECOND') }),
  z.object({ kind: z.literal('OTHER'), contactId: uuidSchema }),
  z.object({ kind: z.literal('NEW'), name: textSchema(1, 80), phone: phoneInputSchema }),
]);
export type ConfirmationRecipientBody = z.infer<typeof confirmationRecipientSchema>;

/**
 * b1208: `POST /orders/:id/confirmation/send` (Idempotency-Key required) `{ channel, recipient? }`. WHATSAPP and
 * SMS need a recipient; COPY carries the primary link, so a recipient sent along is ignored.
 */
export const sendConfirmationSchema = z
  .object({
    channel: z.enum(CONFIRM_SEND_CHANNELS),
    recipient: confirmationRecipientSchema.optional(),
  })
  .superRefine((body, ctx) => {
    if (body.channel !== 'COPY' && !body.recipient) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['recipient'], message: 'REQUIRED' });
    }
  });
export type SendConfirmationInput = z.infer<typeof sendConfirmationSchema>;

/** b1208: `POST /orders/:id/confirmation/no-answer`: no fields (unknown ones are dropped). */
export const noAnswerSchema = z.object({});
export type NoAnswerInput = z.infer<typeof noAnswerSchema>;

/**
 * b1208: `POST /admin/messaging/sms-replies/simulate` (office, test servers): the text exactly as a customer would
 * type it (not trimmed: the parser's tolerance is what is tested).
 */
export const smsReplySimulateSchema = z.object({
  from: phoneInputSchema,
  text: z.string().min(1).max(320),
  /** To replay a delivery in tests. */
  providerMessageId: optionalTextSchema(200),
});
export type SmsReplySimulateInput = z.infer<typeof smsReplySimulateSchema>;

/** The longest comment a customer's answer keeps (code points; `delivery_confirmations.comment` is VARCHAR(300)). */
export const CUSTOMER_COMMENT_MAX = 300;
/** The shortest cleaned comment an "Other problem" answer needs. */
export const CUSTOMER_OTHER_COMMENT_MIN = 3;

/**
 * Cleans a customer's comment in the CUSTOMER_PAGE §4 order: each line break (CRLF, CR, LF) and tab
 * becomes a space; other control characters (U+0000–U+001F, U+007F–U+009F) are removed; runs of spaces
 * become one; trimmed; cut to 300 code points. Empty (or anything that isn't text) gives null.
 */
export function cleanCustomerComment(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // A lone surrogate (half an emoji) becomes U+FFFD: the database can't store one (review23 robustness-jobs-02).
  const cleaned = toWellFormedText(raw)
    .replace(/\r\n|\r|\n|\t/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  const cut = Array.from(cleaned).slice(0, CUSTOMER_COMMENT_MAX).join('').trim();
  return cut === '' ? null : cut;
}

/**
 * `POST /c/:token` (the public form post, after the page's state order). `answer` must be exactly YES,
 * PARTLY, NO or OTHER (`REQUIRED` / `INVALID_CHOICE`: the page answers 400 "Please choose one of the
 * answers below."). `comment` comes out cleaned ({@link cleanCustomerComment}); OTHER needs at least 3
 * characters of it (`NOTE_REQUIRED` on `comment`: the page answers 400 `CONFIRM_NOTE_REQUIRED`). `v` is
 * ignored.
 */
export const customerAnswerSchema = z
  .object({
    answer: z.enum(CONFIRMATION_RESPONSES),
    comment: z.unknown().transform(cleanCustomerComment),
  })
  .superRefine((body, ctx) => {
    if (body.answer === 'OTHER' && (body.comment === null || Array.from(body.comment).length < CUSTOMER_OTHER_COMMENT_MIN)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['comment'],
        message: 'NOTE_REQUIRED',
        params: { min: CUSTOMER_OTHER_COMMENT_MIN },
      });
    }
  });
export type CustomerAnswerInput = z.infer<typeof customerAnswerSchema>;
