/**
 * Customer confirmation (Inc 2, ADR-15) is a record only and never moves money. Inc 1 needs only the
 * answer codes, for setting `confirmation.caseOnAnswers`; the rest of this file is the Inc 2 contract
 * (API_CONTRACT §9.6-§9.7, CUSTOMER_PAGE §10), typed ahead so the apps and the API share it.
 * [b1208] Changes 3–7: case kinds, the driver's and the office's sends, "Finish without answer", recipients
 * and who answered (BUILD_SPEC §3.1).
 */
import type { IsoDateTime, UUID } from './common.types';

/** Mirrors Prisma `ConfirmationResponse` (inc2): All received, Partly received, Not received, Other problem. */
export const ConfirmationResponse = {
  YES: 'YES',
  PARTLY: 'PARTLY',
  NO: 'NO',
  OTHER: 'OTHER',
} as const;
export type ConfirmationResponse = (typeof ConfirmationResponse)[keyof typeof ConfirmationResponse];

/** The four answers, in the page's order. */
export const CONFIRMATION_RESPONSES = ['YES', 'PARTLY', 'NO', 'OTHER'] as const satisfies readonly ConfirmationResponse[];

/** [Inc 2] Mirrors Prisma `ConfirmationStatus`. CANCELLED is reserved: no pilot route writes it (G07-04). */
export const ConfirmationStatus = {
  PENDING: 'PENDING',
  ANSWERED: 'ANSWERED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
} as const;
export type ConfirmationStatus = (typeof ConfirmationStatus)[keyof typeof ConfirmationStatus];

/** [Inc 2] Mirrors Prisma `MessageChannel`. SHARE_LINK is the shop or the office passing the link on from an app. */
export const MessageChannel = {
  SMS: 'SMS',
  WHATSAPP: 'WHATSAPP',
  SHARE_LINK: 'SHARE_LINK',
} as const;
export type MessageChannel = (typeof MessageChannel)[keyof typeof MessageChannel];

/** [Inc 2] Mirrors Prisma `MessageStatus`. SKIPPED: the mock provider, or test mode. DELIVERED comes with delivery reports (later). */
export const MessageStatus = {
  QUEUED: 'QUEUED',
  SENT: 'SENT',
  DELIVERED: 'DELIVERED',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
} as const;
export type MessageStatus = (typeof MessageStatus)[keyof typeof MessageStatus];

/** [Inc 2] Why a message was not sent (`outbound_messages.error_code` of a SKIPPED row, CUSTOMER_PAGE §8). */
export const MESSAGE_SKIP_REASONS = ['MOCK_PROVIDER', 'NOT_A_TEST_PHONE'] as const;
export type MessageSkipReason = (typeof MESSAGE_SKIP_REASONS)[number];

/** [Inc 2] Why a send failed (`error_code` of a FAILED row); the shop maps each to `confirm.smsFailReason.<CODE>`. */
export const MESSAGE_FAIL_CODES = ['INVALID_NUMBER', 'REJECTED', 'TIMEOUT', 'AUTH', 'UNAVAILABLE', 'UNKNOWN'] as const;
export type MessageFailCode = (typeof MESSAGE_FAIL_CODES)[number];

/**
 * [Inc 2] `delivery_confirmations.snapshot`, frozen at delivery: everything the public page shows
 * (CUSTOMER_PAGE §3). Never the customer's name, address, any money, or cylinder numbers.
 */
export interface ConfirmationSnapshot {
  v: 1;
  shop: { name: string; phoneE164: string | null };
  /** The order's short code, for example "AG-0142". */
  orderNo: string;
  deliveredAt: string;
  /**
   * The stop's GIVEN list by size, ascending by weight. b1208: `ordered` is the order's full count for the size
   * (absent on older snapshots); with it, a size ordered but given 0 is listed with `count: 0`. `v` stays 1.
   */
  delivered: { cylinderTypeId: string; size: string; count: number; ordered?: number }[];
  /** The TAKEN_BACK list by size and state, plus the unlabelled counts. */
  takenBack: { cylinderTypeId: string; size: string; state: 'EMPTY' | 'PART_FILLED' | 'FULL'; count: number; unlabelled: boolean }[];
}

/** [Inc 2] The `context` of a CUSTOMER_PROBLEM alert (API_CONTRACT §9.6). */
export interface CustomerProblemContext {
  orderId: string;
  orderShortCode: string;
  distributorId: string;
  answer: ConfirmationResponse;
  comment: string | null;
  /** b1208 (change 7): who answered and how, at the time of the answer; absent on cases opened before b1208. */
  answeredBy?: ConfirmationAnsweredBy;
}

/** b1208 (change 3): context of a CUSTOMER_HAD_NONE case, set once by the visit's finish. */
export interface CustomerHadNoneContext {
  orderId: string;
  orderShortCode: string;
  distributorId: string;
  tripId: string;
  stopId: string;
  /** The effective expected take-back (U-12.6). */
  expected: number;
  /** Taken back on the visit, labelled plus unlabelled. */
  taken: number;
  driver: { id: string; name: string };
}

/** b1208 (change 4): context of a CUSTOMER_NO_ANSWER case. */
export interface CustomerNoAnswerContext {
  orderId: string;
  orderShortCode: string;
  distributorId: string;
  source: ConfirmationNoAnswerSource;
  driver: { id: string; name: string } | null;
  tripId: string | null;
  /** When raised: the driver's sends and all sends of the order. */
  sends: { driver: number; total: number };
  lastSendAt: string | null;
  /** Set when the customer's "All received" closed it (U-17). */
  autoResolved?: { answer: ConfirmationResponse; source: ConfirmationAnswerSource; at: string };
}

/**
 * [Inc 2] How far the current link got, from the newest message row of the current link version
 * (CUSTOMER_PAGE §10): none, SKIPPED or QUEUED for 2 minutes or more → NOT_SENT; QUEUED for less →
 * SMS_SENDING; SENT or DELIVERED → SMS_SENT; FAILED → SMS_FAILED; a share row → SHARED.
 */
export const CONFIRMATION_REACHES = ['NOT_SENT', 'SMS_SENDING', 'SMS_SENT', 'SMS_FAILED', 'SHARED'] as const;
export type ConfirmationReach = (typeof CONFIRMATION_REACHES)[number];

/** [Inc 2] How the shop or the office passed the link on (`POST /orders/:id/confirmation/share`). */
export const CONFIRMATION_SHARE_VIAS = ['WHATSAPP', 'SMS', 'SHARE_SHEET', 'COPY'] as const;
export type ConfirmationShareVia = (typeof CONFIRMATION_SHARE_VIAS)[number];

/** b1208: the kinds of problem (cases): listed, shown to their shop, closed only with a note (U-20). */
export const CASE_KINDS = ['CUSTOMER_PROBLEM', 'CUSTOMER_HAD_NONE', 'CUSTOMER_NO_ANSWER'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];
/** `GET /alerts?type=` and `/alerts/mine?type=`: one kind, or CASES for every kind. */
export const CASE_LIST_TYPES = ['CASES', ...CASE_KINDS] as const;
export type CaseListType = (typeof CASE_LIST_TYPES)[number];

/** b1208: buttons the confirmation offers its caller (§4.4). SHARE stays for the office's older website. */
export const CONFIRMATION_ACTIONS = ['SEND', 'NO_ANSWER', 'NEW_LINK', 'SHARE', 'TEST_REPLY'] as const;
export type ConfirmationAction = (typeof CONFIRMATION_ACTIONS)[number];
/** b1208: what a send asks for. The driver: WHATSAPP, SMS. The office: all three. */
export const CONFIRM_SEND_CHANNELS = ['WHATSAPP', 'SMS', 'COPY'] as const;
export type ConfirmSendChannel = (typeof CONFIRM_SEND_CHANNELS)[number];

/** b1208: mirrors Prisma `ConfirmationRecipientKind`: who a link was sent to. The server decides it from the number. */
export const ConfirmationRecipientKind = {
  MAIN: 'MAIN',
  SECOND: 'SECOND',
  OTHER: 'OTHER',
} as const;
export type ConfirmationRecipientKind = (typeof ConfirmationRecipientKind)[keyof typeof ConfirmationRecipientKind];
export const CONFIRMATION_RECIPIENT_KINDS = ['MAIN', 'SECOND', 'OTHER'] as const satisfies readonly ConfirmationRecipientKind[];

/** b1208: mirrors Prisma `ConfirmationAnswerSource`: how an answer came in. */
export const ConfirmationAnswerSource = {
  LINK: 'LINK',
  LINK_SMS: 'LINK_SMS',
  LINK_SHARED: 'LINK_SHARED',
  SMS_REPLY: 'SMS_REPLY',
} as const;
export type ConfirmationAnswerSource = (typeof ConfirmationAnswerSource)[keyof typeof ConfirmationAnswerSource];
export const CONFIRMATION_ANSWER_SOURCES = ['LINK', 'LINK_SMS', 'LINK_SHARED', 'SMS_REPLY'] as const satisfies readonly ConfirmationAnswerSource[];

/**
 * b1208: mirrors Prisma `ConfirmationNoAnswerSource`: how the step closed without an answer. TRIP_FINISHED and
 * LINK_EXPIRED only while `confirmation.noAnswerAtTripEnd` is on (U-18).
 */
export const ConfirmationNoAnswerSource = {
  DRIVER: 'DRIVER',
  TRIP_FINISHED: 'TRIP_FINISHED',
  LINK_EXPIRED: 'LINK_EXPIRED',
} as const;
export type ConfirmationNoAnswerSource = (typeof ConfirmationNoAnswerSource)[keyof typeof ConfirmationNoAnswerSource];
export const CONFIRMATION_NO_ANSWER_SOURCES = ['DRIVER', 'TRIP_FINISHED', 'LINK_EXPIRED'] as const satisfies readonly ConfirmationNoAnswerSource[];

/** b1208: mirrors Prisma `InboundReplyOutcome`: what an incoming text did. */
export const InboundReplyOutcome = {
  RECORDED: 'RECORDED',
  SAME_ANSWER: 'SAME_ANSWER',
  ALREADY_ANSWERED: 'ALREADY_ANSWERED',
  CLOSED: 'CLOSED',
  NO_MATCH: 'NO_MATCH',
  NOT_UNDERSTOOD: 'NOT_UNDERSTOOD',
  STAFF_NUMBER: 'STAFF_NUMBER',
  REPLIES_OFF: 'REPLIES_OFF',
  CONFIRMATIONS_OFF: 'CONFIRMATIONS_OFF',
} as const;
export type InboundReplyOutcome = (typeof InboundReplyOutcome)[keyof typeof InboundReplyOutcome];
export const INBOUND_REPLY_OUTCOMES = [
  'RECORDED',
  'SAME_ANSWER',
  'ALREADY_ANSWERED',
  'CLOSED',
  'NO_MATCH',
  'NOT_UNDERSTOOD',
  'STAFF_NUMBER',
  'REPLIES_OFF',
  'CONFIRMATIONS_OFF',
] as const satisfies readonly InboundReplyOutcome[];

/** b1208: who should get the link. The server decides the kind from the number (NEW with the main number → MAIN). */
export type ConfirmationRecipientInput =
  | { kind: 'MAIN' }
  | { kind: 'SECOND' }
  | { kind: 'OTHER'; contactId: UUID }
  | { kind: 'NEW'; name: string; phone: string };

/** b1208: one row of the "Send to" picker (driver step, office resend); in ConfirmationView.recipientOptions. */
export interface ConfirmationRecipientOption {
  /** 'MAIN' | 'SECOND' | the contact id. */
  key: string;
  kind: ConfirmationRecipientKind;
  contactId: UUID | null;
  /** MAIN: the customer's name; SECOND: null (apps say "Second number"); OTHER: the saved name. */
  name: string | null;
  /** E.164; null when the stored main number isn't a Pakistani mobile. */
  phoneE164: string | null;
  phoneDisplay: string;
  /** Why it can't be picked; null when it can. */
  blocked: 'INVALID_NUMBER' | 'STAFF' | null;
  /** A text can go out to it now (U-22). */
  smsOk: boolean;
  /** OTHER: what this person answered last time; else null. */
  lastAnswer: ConfirmationResponse | null;
  /** Sends of this order's link to this number. */
  sent: { count: number; lastAt: IsoDateTime; lastChannel: ConfirmSendChannel | 'OTHER_APP' } | null;
}

/** b1208: who answered and how. kind null = the order's own (unaddressed) link. */
export interface ConfirmationAnsweredBy {
  kind: ConfirmationRecipientKind | null;
  name: string | null;
  phoneE164: string | null;
  source: ConfirmationAnswerSource;
}

/** b1208: a text received for this order (office only). */
export interface ConfirmationReplyDto {
  id: UUID;
  at: IsoDateTime;
  fromPhoneE164: string | null;
  text: string;
  outcome: InboundReplyOutcome;
  answer: ConfirmationResponse | null;
  simulated: boolean;
}

/** b1208: one logged send (never raw provider names). */
export interface ConfirmSendDto {
  /** sentAt, else createdAt. */
  at: IsoDateTime;
  /** Share-sheet rows of old shop builds read OTHER_APP. */
  channel: ConfirmSendChannel | 'OTHER_APP';
  /** confirm §2.5.1 mapping (QUEUED_LOST_AFTER_MS). */
  state: 'SENDING' | 'SENT' | 'NOT_SENT' | 'FAILED';
  /** FAILED: a MessageFailCode; NOT_SENT: MOCK_PROVIDER | NOT_A_TEST_PHONE | LOST; else null. */
  reason: string | null;
  by: { role: 'DRIVER' | 'OFFICE' | 'SHOP' | 'SYSTEM'; name: string | null };
  /** Null for COPY and OTHER_APP. */
  to: { kind: ConfirmationRecipientKind | null; name: string | null; phoneDisplay: string } | null;
  /** Sent with an earlier link version. */
  oldLink: boolean;
}

/** b1208: `POST /orders/:id/confirmation/send`. */
export interface ConfirmationSendResult {
  view: ConfirmationView;
  /** WHATSAPP only: wa.me/<number>?text=<v1 text with the recipient's SHARE link>. */
  whatsappUrl: string | null;
  /** WHATSAPP and COPY. */
  message: string | null;
  /** COPY only: the primary link. */
  url: string | null;
}

/** b1208: a finished visit's customer OK, for the driver's trip screens. status is effective (past expiry → EXPIRED). */
export interface StopConfirmDto {
  status: ConfirmationStatus;
  response: ConfirmationResponse | null;
  noAnswer: boolean;
  caseOpen: boolean;
  sendsUsed: number;
  sendsLimit: number;
  /** b1208 review (OWN-4): answered by an OTHER recipient, as OrderConfirmationSummary.byOther (owner rule 7's label). */
  byOther?: boolean;
}

/** b1208: the answer chip's value, one rule for every app (`deriveAnswerChip`, shared-utils). */
export type AnswerChipValue = ConfirmationResponse | 'PENDING' | 'EXPIRED' | 'UNCONFIRMED' | 'CANCELLED';

/** [Inc 2] `GET /orders/:id/confirmation`, and the answer of `new-link` (CUSTOMER_PAGE §10). */
export interface ConfirmationView {
  orderId: string;
  orderShortCode: string;
  status: ConfirmationStatus;
  response: ConfirmationResponse | null;
  /** b1208: null for a driver caller, always (the note may be about him). */
  comment: string | null;
  respondedAt: string | null;
  expiresAt: string;
  reach: ConfirmationReach;
  /** The newest row of the current link version; null right after a new link. */
  lastMessage: {
    channel: string;
    status: string;
    errorCode: string | null;
    at: string;
    byName: string | null;
    via: ConfirmationShareVia | null;
  } | null;
  customer: { name: string; phoneDisplay: string; phoneValid: boolean };
  /** b1208: `ordered` is the order's full count for the size (a size given 0 is listed). */
  delivered: { size: string; count: number; ordered?: number }[];
  takenBack: { size: string; state: string; count: number; unlabelled: boolean }[];
  /** b1208: an open CUSTOMER_PROBLEM **or** CUSTOMER_NO_ANSWER case. */
  caseOpen: boolean;
  /** b1208: widened (§4.4). The shop gets []. */
  allowedActions: ConfirmationAction[];
  /** b1208: the driver's sends: used of limit. */
  driverSends?: { used: number; limit: number };
  /** b1208: set once the step closed without an answer. */
  noAnswer?: { at: IsoDateTime; source: ConfirmationNoAnswerSource; byName: string | null } | null;
  /** b1208: the newest send of any link version. */
  lastSend?: ConfirmSendDto | null;
  /** b1208: office only (null for others): the sends, newest first, at most 20. */
  sends?: ConfirmSendDto[] | null;
  /** b1208: the picker's rows (the shop gets []). */
  recipientOptions?: ConfirmationRecipientOption[];
  /** b1208: the last valid recipient used for this order, else MAIN if usable, else SECOND if usable, else null. */
  defaultRecipientKey?: string | null;
  /** b1208: null until answered. */
  answeredBy?: ConfirmationAnsweredBy | null;
  /** b1208: office only (null for others): the texts received for this order, newest first, at most 20. */
  replies?: ConfirmationReplyDto[] | null;
}

/** [Inc 2] `POST /orders/:id/confirmation/share`. The URLs are null when the customer's phone is invalid. */
export interface ConfirmationShareResult {
  url: string;
  message: string;
  whatsappUrl: string | null;
  smsUrl: string | null;
  expiresAt: string;
}

/** [Inc 2] The confirmation summary on order lists (`GET /orders?tab`, `GET /orders/board`). */
export interface OrderConfirmationSummary {
  status: ConfirmationStatus;
  response: ConfirmationResponse | null;
  /** b1208: an open CUSTOMER_PROBLEM **or** CUSTOMER_NO_ANSWER case. */
  caseOpen: boolean;
  /** b1208: the step closed without an answer, at any time. */
  noAnswer?: boolean;
  /** b1208: answered by an OTHER recipient. */
  byOther?: boolean;
}

/** [Inc 2] A customer problem case is OPEN until the office resolves it with a note (API_CONTRACT §9.6). */
export const CASE_STATUSES = ['OPEN', 'RESOLVED'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

/**
 * [Inc 2] A customer problem (`GET /alerts?type=CUSTOMER_PROBLEM`, `GET /alerts/mine`,
 * `POST /alerts/:id/resolve`; API_CONTRACT §9.6). `allowedActions` is `[]` for the shop.
 * [b1208] One model for every case kind (U-20).
 */
export interface CaseDto {
  id: string;
  status: CaseStatus;
  /** b1208: absent (older server) reads CUSTOMER_PROBLEM. */
  kind?: CaseKind;
  order: { id: string; shortCode: string };
  /**
   * CUSTOMER_PROBLEM: the answer that opened it. CUSTOMER_NO_ANSWER: an answer that came after it opened, else
   * null. CUSTOMER_HAD_NONE: null. (b1208: was always set.)
   */
  answer: ConfirmationResponse | null;
  /** CUSTOMER_PROBLEM only. */
  comment: string | null;
  /** b1208: CUSTOMER_HAD_NONE: what came back at the door. */
  takeBack?: { expected: number; taken: number; driverName: string } | null;
  /** b1208: CUSTOMER_NO_ANSWER: how it opened. */
  noAnswer?: { source: ConfirmationNoAnswerSource; driverName: string | null } | null;
  /** b1208: from context.answeredBy (problem) or the confirmation row (no-answer); null before b1208. */
  answeredBy?: ConfirmationAnsweredBy | null;
  /** b1208: closed by the customer's "All received" (resolvedBy null). */
  autoResolved?: { answer: ConfirmationResponse; source: ConfirmationAnswerSource; at: IsoDateTime } | null;
  customerName: string;
  distributor: { id: string; businessName: string };
  openedAt: string;
  resolvedAt: string | null;
  resolvedBy: { id: string; name: string } | null;
  resolutionNote: string | null;
  allowedActions: 'RESOLVE'[];
}
