/**
 * Mirrors of the Prisma alert enums (schema.prisma), for the legacy `/alerts` and `/alert-rules`
 * routes (API_CONTRACT §7.2) and the Inc 2 cases. The API's prisma-enum-mirrors spec fails if a copy
 * drifts from the schema.
 */

/** Mirrors Prisma `AlertSeverity`. */
export const AlertSeverity = {
  INFO: 'INFO',
  WARNING: 'WARNING',
  CRITICAL: 'CRITICAL',
} as const;
export type AlertSeverity = (typeof AlertSeverity)[keyof typeof AlertSeverity];

/** Mirrors Prisma `AlertStatus`. */
export const AlertStatus = {
  OPEN: 'OPEN',
  ACKNOWLEDGED: 'ACKNOWLEDGED',
  RESOLVED: 'RESOLVED',
} as const;
export type AlertStatus = (typeof AlertStatus)[keyof typeof AlertStatus];

/**
 * Mirrors Prisma `AlertType`. `WALLET_CHECK_MISMATCH` is raised by the nightly wallet check (§8.5).
 * [Inc 2] `CUSTOMER_PROBLEM` is a case opened by a confirmation answer (context
 * `CustomerProblemContext`); `VAN_NOT_EMPTY` is one unresolved alert per van holding cylinders at the
 * cut-off or after a finish with leftovers (context {@link VanNotEmptyContext}).
 * [Inc 3] `DAY_END_SUBMITTED` tells the office a shop sent its day-end for approval (resource the day,
 * context {@link DayEndSubmittedContext}); one per day, resolved by the approve or the send-back.
 * [b1208] `CUSTOMER_HAD_NONE` is a case opened by a visit's short take-back with "Customer had none" (context
 * `CustomerHadNoneContext`); `CUSTOMER_NO_ANSWER` is a case opened when the visit ended without the customer's
 * answer (context `CustomerNoAnswerContext`). Both are WARNING, carry `distributorId` and have resource
 * `Order`; at most one open case per order and kind (`CASE_KINDS`).
 */
export const AlertType = {
  DISPATCH_NO_CANDIDATE: 'DISPATCH_NO_CANDIDATE',
  LOW_STOCK: 'LOW_STOCK',
  ORDER_STUCK_PENDING: 'ORDER_STUCK_PENDING',
  DRIVER_OFFLINE_WHILE_ON_TRIP: 'DRIVER_OFFLINE_WHILE_ON_TRIP',
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  RECONCILIATION_MISMATCH: 'RECONCILIATION_MISMATCH',
  CYLINDER_LOST: 'CYLINDER_LOST',
  DISTRIBUTOR_BALANCE_LOW: 'DISTRIBUTOR_BALANCE_LOW',
  DISTRIBUTOR_CREDIT_OVER: 'DISTRIBUTOR_CREDIT_OVER',
  STORE_STOCK_LOW: 'STORE_STOCK_LOW',
  SPECIAL_CLIENT: 'SPECIAL_CLIENT',
  OTHER: 'OTHER',
  WALLET_CHECK_MISMATCH: 'WALLET_CHECK_MISMATCH',
  CUSTOMER_PROBLEM: 'CUSTOMER_PROBLEM',
  VAN_NOT_EMPTY: 'VAN_NOT_EMPTY',
  DAY_END_SUBMITTED: 'DAY_END_SUBMITTED',
  CUSTOMER_HAD_NONE: 'CUSTOMER_HAD_NONE',
  CUSTOMER_NO_ANSWER: 'CUSTOMER_NO_ANSWER',
} as const;
export type AlertType = (typeof AlertType)[keyof typeof AlertType];

/** [Inc 2] The `context` of a VAN_NOT_EMPTY alert (API_CONTRACT §9.9); a new raise only updates it. */
export interface VanNotEmptyContext {
  vehicleId: string;
  plateNo: string;
  count: number;
  tripId: string | null;
  leftoverReason: string | null;
}

/**
 * [Inc 3] The `context` of a DAY_END_SUBMITTED alert (API_CONTRACT §10.2): raised by the shop's submit
 * with resourceType `DayClose` and resourceId the day, deduplicated per day (a repeat submit raises
 * nothing new), resolved by the office's approve or send-back. `businessDate` is `YYYY-MM-DD`.
 */
export interface DayEndSubmittedContext {
  dayCloseId: string;
  distributorId: string;
  businessDate: string;
  version: number;
  differences: number;
  /** The shop's note on the submit (at most 300 characters), or null. */
  note: string | null;
}

/**
 * Mirrors Prisma `AlertRuleKind`. `DISTRIBUTOR_CREDIT_OVER` is retired: balances can't go negative
 * (ADR-06), so such a rule can't be created or set active, and inc1a switched the old ones off.
 */
export const AlertRuleKind = {
  DISTRIBUTOR_BALANCE_LOW: 'DISTRIBUTOR_BALANCE_LOW',
  DISTRIBUTOR_CREDIT_OVER: 'DISTRIBUTOR_CREDIT_OVER',
  STORE_STOCK_LOW: 'STORE_STOCK_LOW',
  SPECIAL_CLIENT: 'SPECIAL_CLIENT',
} as const;
export type AlertRuleKind = (typeof AlertRuleKind)[keyof typeof AlertRuleKind];
