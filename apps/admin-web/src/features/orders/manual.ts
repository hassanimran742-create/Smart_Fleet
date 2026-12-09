import type { CylinderHistoryDto, CylinderMakerRef, GiveShortReason, ManualDeliveryProblemReason, OrderDto } from '@smartfleet/shared-types';
import type { ManualDeliveryV2Input } from '@smartfleet/shared-validation';
import { codeOfNumber } from '../cylinders/code';

/**
 * The rules of "Mark delivered…" in Inc 2 (UX_ADMIN §3.4, API_CONTRACT §9.5), kept apart from the dialog
 * so they read as a list. The server decides: these checks only show early, on each chip, what it would
 * refuse, and only when the facts make it certain. Nothing here moves money.
 *
 * b1208 (U-12.2, visit §2.8, cylinders §8.3): the office may deliver fewer than ordered with a reason ("Or deliver
 * fewer · why?", sent as `giveShort`), never more; what the driver already delivered on the open visit counts
 * without being named again, so the body may name nothing then; a serial two makers share asks "pick the maker" on
 * its chip, and the pick stores the label ("FAS 240225") as the chip's code, so the body never needs a maker id; a
 * cylinder's owner is compared by its distributor (labels no longer carry a shop code). No i18n or HTTP here: the
 * API's tests load this file too (`review23/holder-scans/manual-delivery-own-customer-words`).
 */

/** The states a taken-back cylinder can come back in. */
export const MANUAL_RETURN_STATES = ['EMPTY', 'PART_FILLED', 'FULL'] as const;
export type ManualReturnState = (typeof MANUAL_RETURN_STATES)[number];

/** Why a named cylinder can't be used: the words of `orders:manual.problem.*`. */
export type ChipProblemKind =
  | 'WRONG_OWNER'
  | 'NOT_FULL'
  | 'BLOCKED'
  | 'WRONG_SIZE'
  | 'WITH_CUSTOMER'
  | 'ON_VAN'
  | 'NOT_AVAILABLE'
  | 'NOT_WITH_THIS_CUSTOMER'
  | 'LISTED_TWICE'
  | 'UNKNOWN'
  | 'TOO_MANY'
  | 'NOT_CHECKED'
  /** b1208: a serial two makers share; the chip offers a button per maker. */
  | 'PICK_MAKER';

export interface ChipProblem {
  kind: ChipProblemKind;
  /** The size, for "order doesn't need 6 kg". */
  size?: string;
  /** PICK_MAKER: the serial as the server read it ("240225"), and the makers that use it. */
  serial?: string;
  makers?: readonly CylinderMakerRef[];
}

/** One cylinder named in the dialog. */
export interface NamedCylinder {
  /** The chip's identity: the code in upper case (a number named twice is one chip). */
  key: string;
  /**
   * What is looked up and sent: the full number ("AG-C0001"), the QR value as scanned, a serial or a label. b1208:
   * once the lookup finds the cylinder, its label ("FAS 240225", "AG-C0042"), which names it on the server too.
   */
  code: string;
  /** b1208: the other ways to look the text up, tried in order when `code` finds nothing (`lookupCodes`). */
  fallbacks?: string[];
  /** What the chip shows before "·": the cylinder's number once it is known. */
  label: string;
  status: 'checking' | 'ok' | 'problem';
  /** The cylinder the lookup found: two spellings of one cylinder (a QR value and its number) are one. */
  cylinderId?: string;
  size: { id: string; label: string } | null;
  problem: ChipProblem | null;
  /** Taken back only: the state it comes back in. */
  returnState?: ManualReturnState;
}

/** The order's distributor code ("AG"): the office view carries it, else it is read from the order number. */
export function orderDistributorCode(order: Pick<OrderDto, 'distributor' | 'shortCode'>): string | null {
  if (order.distributor?.code) return order.distributor.code;
  const match = /^([A-Z][A-Z0-9]{1,5})-\d+$/.exec(order.shortCode);
  return match ? (match[1] ?? null) : null;
}

/**
 * Same owner: another distributor's cylinder is "another shop's cylinder". b1208 (cylinders §8.3): compared by the
 * cylinder's distributor (`history.cylinder.distributor.id`) and the order's (`order.distributor.id`), because a
 * label ("FAS 240225") carries no shop code; an older server without them is compared by the old number's code.
 */
export function ownerProblem(
  history: CylinderHistoryDto,
  order: Pick<OrderDto, 'distributor'>,
  distributorCode: string | null,
): ChipProblem | null {
  const owner = history.cylinder.distributor?.id;
  const ours = order.distributor?.id;
  if (owner && ours) return owner !== ours ? { kind: 'WRONG_OWNER' } : null;
  const code = codeOfNumber(history.cylinder.shortCode);
  return code && distributorCode && code !== distributorCode ? { kind: 'WRONG_OWNER' } : null;
}

/**
 * A delivered cylinder, in the server's order (WRONG_OWNER, BLOCKED, NOT_FULL, WRONG_SIZE, NOT_AVAILABLE):
 * the order's distributor's, not damaged or lost, full, of a size in the order, and in the store or on
 * this trip's van. A cylinder already with this customer may be one the driver gave on this visit, which
 * the server counts as named, so it isn't flagged.
 */
export function checkDelivered(history: CylinderHistoryDto, order: OrderDto, distributorCode: string | null): ChipProblem | null {
  const owner = ownerProblem(history, order, distributorCode);
  if (owner) return owner;
  const { state, size } = history.cylinder;
  if (state === 'FAULTY' || state === 'LOST') return { kind: 'BLOCKED' };
  if (state !== 'FULL') return { kind: 'NOT_FULL' };
  if (!order.lines.some((line) => line.cylinderTypeId === size.id)) return { kind: 'WRONG_SIZE', size: size.label };
  const { holder } = history;
  if (holder.type === 'CLIENT' && holder.label !== order.client.name) return { kind: 'WITH_CUSTOMER' };
  if (holder.type === 'VEHICLE' && holder.label !== order.trip?.vehicle.plateNo) return { kind: 'ON_VAN' };
  return null;
}

/** A taken-back cylinder: the order's distributor's, and with this customer now. */
export function checkTakenBack(history: CylinderHistoryDto, order: OrderDto, distributorCode: string | null): ChipProblem | null {
  const owner = ownerProblem(history, order, distributorCode);
  if (owner) return owner;
  const { holder } = history;
  if (holder.type !== 'CLIENT' || holder.label !== order.client.name) return { kind: 'NOT_WITH_THIS_CUSTOMER' };
  return null;
}

/** The server's refusal (`MANUAL_DELIVERY_CYLINDERS_MISMATCH.details.problems[]`) as chip words. */
export function serverProblem(
  problem: { reason: ManualDeliveryProblemReason; holderType?: 'VEHICLE' | 'CLIENT' },
  size: string | undefined,
): ChipProblem {
  switch (problem.reason) {
    case 'NOT_AVAILABLE':
      return { kind: problem.holderType === 'CLIENT' ? 'WITH_CUSTOMER' : problem.holderType === 'VEHICLE' ? 'ON_VAN' : 'NOT_AVAILABLE' };
    case 'WRONG_SIZE':
      return { kind: 'WRONG_SIZE', size };
    default:
      return { kind: problem.reason };
  }
}

/**
 * A cylinder named twice, under two spellings or in both lists, is "listed twice" on its later chip (the
 * server refuses it as LISTED_TWICE): a cylinder can't be both delivered and taken back on one visit.
 */
export function markListedTwice(delivered: readonly NamedCylinder[], takenBack: readonly NamedCylinder[]): [NamedCylinder[], NamedCylinder[]] {
  const seen = new Set<string>();
  const mark = (chips: readonly NamedCylinder[]) =>
    chips.map((chip): NamedCylinder => {
      if (!chip.cylinderId) return chip;
      if (seen.has(chip.cylinderId)) return { ...chip, status: 'problem', problem: { kind: 'LISTED_TWICE' } };
      seen.add(chip.cylinderId);
      return chip;
    });
  return [mark(delivered), mark(takenBack)];
}

/** One size of the order: how many it needs and how many usable cylinders are named. */
export interface SizeProgress {
  cylinderTypeId: string;
  sizeLabel: string;
  needed: number;
  named: number;
}

/**
 * The delivered chips with what the counts add: a usable cylinder beyond what its size needs is "more
 * than the order needs" (the counts must equal the order lines, §9.5). b1208: what the driver already delivered on
 * the open visit (and no chip names again) takes its place first; fewer is allowed with a reason, more never.
 */
export function withCountProblems(delivered: readonly NamedCylinder[], order: OrderDto, driverGiven: readonly DriverGiven[] = []): NamedCylinder[] {
  const fromDriver = driverGivenNotNamed(driverGiven, delivered);
  const left = new Map(
    order.lines.map((line) => [line.cylinderTypeId, line.fullCount - fromDriver.filter((item) => item.cylinderTypeId === line.cylinderTypeId).length]),
  );
  return delivered.map((chip) => {
    if (chip.status !== 'ok' || !chip.size) return chip;
    const remaining = left.get(chip.size.id) ?? 0;
    if (remaining <= 0) return { ...chip, status: 'problem', problem: { kind: 'TOO_MANY' } };
    left.set(chip.size.id, remaining - 1);
    return chip;
  });
}

/** b1208: a cylinder the driver handed over on the open visit (`progress.give.items`): it counts as delivered. */
export interface DriverGiven {
  /** Its label ("FAS 240225", "AG-C0001"). */
  label: string;
  cylinderTypeId: string;
  sizeLabel: string;
}

/** The driver's hand-overs that no usable chip names again (a chip naming one counts it once, as the server does). */
export function driverGivenNotNamed(driverGiven: readonly DriverGiven[], delivered: readonly NamedCylinder[]): DriverGiven[] {
  const named = new Set(delivered.filter((chip) => chip.status !== 'problem').map((chip) => chip.label.toUpperCase()));
  return driverGiven.filter((item) => !named.has(item.label.toUpperCase()));
}

/**
 * Per size: needed and named (usable chips only, never more than needed). b1208 (U-12.2): the driver's own
 * hand-overs on the open visit count too, whether or not a chip names them.
 */
export function sizeProgress(delivered: readonly NamedCylinder[], order: OrderDto, driverGiven: readonly DriverGiven[] = []): SizeProgress[] {
  const fromDriver = driverGivenNotNamed(driverGiven, delivered);
  return order.lines.map((line) => {
    const usable = delivered.filter((chip) => chip.status === 'ok' && chip.size?.id === line.cylinderTypeId).length;
    const given = fromDriver.filter((item) => item.cylinderTypeId === line.cylinderTypeId).length;
    return { cylinderTypeId: line.cylinderTypeId, sizeLabel: line.sizeLabel, needed: line.fullCount, named: Math.min(usable + given, line.fullCount) };
  });
}

/** b1208 (cylinders §8.3): "240225 · pick the maker": the chip waits for a maker to be picked. */
export function pickMakerChip(chip: NamedCylinder, serial: string, makers: readonly CylinderMakerRef[]): NamedCylinder {
  return { ...chip, label: serial, status: 'problem', problem: { kind: 'PICK_MAKER', serial, makers }, cylinderId: undefined, size: null, fallbacks: [] };
}

/**
 * The picked maker's label form ("FAS 240225"): the chip is checked again with it and keeps it as its code, so the
 * body names the cylinder without a maker id.
 */
export function pickedCode(maker: Pick<CylinderMakerRef, 'shortName'>, serial: string): string {
  return `${maker.shortName} ${serial.trim()}`;
}

/** The chip after a maker is picked: checked again, under the label form. */
export function withPickedMaker(chip: NamedCylinder, maker: Pick<CylinderMakerRef, 'shortName'>): NamedCylinder {
  const serial = chip.problem?.serial ?? chip.label;
  const code = pickedCode(maker, serial);
  return { ...chip, key: code.toUpperCase(), code, label: code, status: 'checking', problem: null, fallbacks: [] };
}

/** b1208 (visit §2.8): "Or deliver fewer · why?": the reason picked, and the note Other needs (3–300). */
export interface ManualShort {
  reasonCode: GiveShortReason | null;
  note: string;
}

/** The note Other needs to deliver fewer (`giveShortSchema`). */
export const GIVE_SHORT_NOTE_MIN = 3;
/** The office's own reason note for Other (the API's `reason`). */
export const MANUAL_NOTE_MIN = 10;

/** What stops "Mark delivered" from sending, in the order the dialog points at it; null when it can send. */
export type ManualBlock =
  /** A chip can't be used (red), or still asks for its maker. */
  | 'CHIPS'
  /** A chip is still being checked. */
  | 'CHECKING'
  /** Nothing named and nothing delivered by the driver: "Could not deliver" is the way. */
  | 'NOTHING'
  /** Sizes are missing and no reason to deliver fewer is picked: "Still needed" turns red, "Or deliver fewer · why?" shows. */
  | 'MISSING'
  /** Fewer with Other and no note. */
  | 'SHORT_NOTE'
  /** No reason picked for marking it delivered. */
  | 'REASON'
  /** The reason Other without its note. */
  | 'NOTE';

export interface ManualState {
  /** The delivered and taken-back chips as shown (every rule applied). */
  delivered: readonly NamedCylinder[];
  takenBack: readonly NamedCylinder[];
  progress: readonly SizeProgress[];
  /** The office's reason (Not scanned at the store, Driver's phone not working, Other), and Other's note. */
  reason: string | null;
  note: string;
  short: ManualShort;
}

/** True when the delivery gives fewer than the order: some size is named (or given) short. */
export function isFewer(progress: readonly SizeProgress[]): boolean {
  return progress.some((size) => size.named < size.needed);
}

export function manualBlock(state: ManualState): ManualBlock | null {
  const chips = [...state.delivered, ...state.takenBack];
  if (chips.some((chip) => chip.status === 'problem')) return 'CHIPS';
  if (chips.some((chip) => chip.status === 'checking')) return 'CHECKING';
  const given = state.progress.reduce((sum, size) => sum + size.named, 0);
  if (given === 0) return isFewer(state.progress) && state.short.reasonCode !== null ? 'NOTHING' : 'MISSING';
  if (isFewer(state.progress)) {
    if (state.short.reasonCode === null) return 'MISSING';
    if (state.short.reasonCode === 'OTHER' && state.short.note.trim().length < GIVE_SHORT_NOTE_MIN) return 'SHORT_NOTE';
  }
  if (state.reason === null) return 'REASON';
  if (state.reason === 'OTHER' && state.note.trim().length < MANUAL_NOTE_MIN) return 'NOTE';
  return null;
}

/**
 * The body of `POST /orders/:id/manual-delivery` (API_CONTRACT §9.5; b1208 U-12.2): the reason's words (or Other's
 * note), every named cylinder by its code, the taken-back ones with their state, and `giveShort` only when the
 * delivery gives fewer than ordered (the picked reason; Other's note).
 */
export function manualBody(state: Pick<ManualState, 'delivered' | 'takenBack' | 'progress' | 'short'>, reasonWords: string): ManualDeliveryV2Input {
  const body: ManualDeliveryV2Input = {
    reason: reasonWords,
    cylinders: state.delivered.map((chip) => ({ code: chip.code })),
    takenBack: state.takenBack.length > 0 ? state.takenBack.map((chip) => ({ code: chip.code, returnState: chip.returnState ?? 'EMPTY' })) : undefined,
  };
  if (isFewer(state.progress) && state.short.reasonCode) {
    const note = state.short.note.trim();
    body.giveShort = state.short.reasonCode === 'OTHER' ? { reasonCode: 'OTHER', note } : { reasonCode: state.short.reasonCode };
  }
  return body;
}
