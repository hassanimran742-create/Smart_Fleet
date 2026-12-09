import type { Payment, Prisma } from '@prisma/client';
import type {
  IdName,
  PayerChannel,
  PaymentAction,
  PaymentDto,
  PaymentStage,
  PaymentStatusValue,
  TopupRejectReason,
} from '@smartfleet/shared-types';
import { TOPUP_REJECT_REASONS } from '@smartfleet/shared-types';
import { formatNo } from '@smartfleet/shared-utils';

/** Who reads a top-up request: distributors never see the office's bank details or reviewer. */
export type PaymentView = 'DISTRIBUTOR' | 'OFFICE';

/** What every PaymentDto needs loaded with the payment. */
export const PAYMENT_INCLUDE = {
  distributor: { select: { id: true, businessName: true, code: true } },
  proofFile: { select: { storageKey: true } },
} as const satisfies Prisma.PaymentInclude;

export type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof PAYMENT_INCLUDE }>;

/** The human number of a top-up request, "AG-T031" ("" for a legacy row without one). */
export function topupShortCode(code: string | null, requestNo: number | null): string {
  return requestNo === null ? '' : formatNo(code, 'TOPUP', requestNo);
}

/** The stage people see (API_CONTRACT §1.4): PENDING → BEING_CHECKED, SUCCESS → ADDED, the rest NOT_ADDED. */
export function paymentStage(status: PaymentStatusValue): PaymentStage {
  if (status === 'PENDING') return 'BEING_CHECKED';
  if (status === 'SUCCESS') return 'ADDED';
  return 'NOT_ADDED';
}

/** b1208 (change 9): a screenshot is attached: a stored file, or an old row's slip URL (uploads.md §2.2). */
export function hasProof(row: Pick<Payment, 'proofFileId' | 'proofUrl'>): boolean {
  return row.proofFileId !== null || (row.proofUrl ?? '') !== '';
}

/** b1208: {@link hasProof} as a Prisma filter (the office summary). */
export const PAYMENT_HAS_PROOF: Prisma.PaymentWhereInput = {
  OR: [{ proofFileId: { not: null } }, { AND: [{ proofUrl: { not: null } }, { NOT: { proofUrl: '' } }] }],
};

/** b1208: no screenshot, as a Prisma filter. It holds an `OR`: combine it with `AND: [...]`, never by spreading. */
export const PAYMENT_NO_PROOF: Prisma.PaymentWhereInput = { proofFileId: null, OR: [{ proofUrl: null }, { proofUrl: '' }] };

/**
 * The buttons the caller may press (API_CONTRACT §1.6), only while the request is being checked:
 * - the office: APPROVE for a manual bank top-up that has its screenshot (b1208: or while `topup.proofRequired`
 *   is off), and REJECT whatever its provider;
 * - the owning distributor (b1208): ADD_PROOF, to add or change the screenshot.
 */
export function paymentActions(
  row: Pick<PaymentRow, 'status' | 'provider' | 'proofFileId' | 'proofUrl'>,
  view: PaymentView,
  proofRequired: boolean,
): PaymentAction[] {
  if (row.status !== 'PENDING') return [];
  if (view === 'DISTRIBUTOR') return ['ADD_PROOF'];
  const approvable = row.provider === 'BANK_MANUAL' && (hasProof(row) || !proofRequired);
  return approvable ? ['APPROVE', 'REJECT'] : ['REJECT'];
}

/** What was added to the wallet: the bank amount once approved (old approvals: the requested amount). */
export function creditedPaisa(row: Pick<PaymentRow, 'status' | 'bankAmountPaisa' | 'amountPaisa'>): bigint | null {
  if (row.status !== 'SUCCESS') return null;
  return row.bankAmountPaisa ?? row.amountPaisa;
}

function rejectReason(code: string | null): TopupRejectReason | null {
  return (TOPUP_REJECT_REASONS as readonly string[]).includes(code ?? '') ? (code as TopupRejectReason) : null;
}

/**
 * A top-up request as the API sends it (API_CONTRACT §7). `proofUrl` is signed for one hour by the
 * caller; `reviewer` is the office user who approved or rejected it; `proofRequired` is the setting
 * `topup.proofRequired` (b1208: `hasProof`, `needsProof` and the actions follow it).
 */
export function toPaymentDto(
  row: PaymentRow,
  view: PaymentView,
  extra: { proofUrl: string | null; reviewer: IdName | null; proofRequired: boolean },
): PaymentDto {
  const decided = row.status !== 'PENDING';
  const credited = creditedPaisa(row);
  const dto: PaymentDto = {
    id: row.id,
    requestNo: row.requestNo ?? 0,
    shortCode: topupShortCode(row.distributor.code, row.requestNo),
    amountPaisa: row.amountPaisa.toString(),
    creditedPaisa: credited === null ? null : credited.toString(),
    status: row.status,
    stage: paymentStage(row.status),
    payerName: row.payerName,
    payerChannel: (row.payerChannel as PayerChannel | null) ?? null,
    transactionId: row.transactionId,
    proofUrl: extra.proofUrl,
    hasProof: hasProof(row),
    needsProof: row.status === 'PENDING' && !hasProof(row) && extra.proofRequired,
    createdAt: row.createdAt.toISOString(),
    reviewedAt: decided && row.completedAt ? row.completedAt.toISOString() : null,
    rejectReasonCode: rejectReason(row.rejectReasonCode),
    rejectNote: row.rejectNote,
    allowedActions: paymentActions(row, view, extra.proofRequired),
  };
  if (view === 'OFFICE') {
    dto.distributor = { id: row.distributor.id, businessName: row.distributor.businessName, code: row.distributor.code ?? '' };
    dto.bankReference = row.bankReference;
    dto.bankAmountPaisa = row.bankAmountPaisa === null ? null : row.bankAmountPaisa.toString();
    dto.bankReceivedAt = row.bankReceivedAt ? row.bankReceivedAt.toISOString() : null;
    dto.reviewedBy = extra.reviewer;
  }
  return dto;
}
