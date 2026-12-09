import type { GiveShortReason, StopConfirmDto, StopProgressCylinder, TakeBackShortReason, UUID } from '@smartfleet/shared-types';
import { normalizeSerial } from '@smartfleet/shared-utils';
import type { ScanRead } from '../../ui/scan';
import {
  deliveryOf,
  isTripOpen,
  orderOf,
  shortCodeOf,
  type DeliveryProgress,
  type TripDetail,
  type TripStop,
} from './tripModel';

/**
 * The visit's plain logic (driver spec R5; b1208 visit §2.6 and U-12.3, U-19), with no React and no React Native,
 * so the API's unit tests load it (mobile-b1208-driver.spec.ts, DRV-071, DRV-072). VisitScreen only renders it.
 */

/**
 * Where a visit is (driver spec R5): on the way until "I've arrived"; deliver; take back until "Finish visit"; then
 * done. NOT_DELIVERED or CANCELLED when the order failed or was cancelled; CLOSED when the trip ended before this
 * visit did.
 */
export type VisitPhase = 'DRIVE' | 'DELIVER' | 'TAKE_BACK' | 'DONE' | 'NOT_DELIVERED' | 'CANCELLED' | 'CLOSED';

/**
 * b1208: the step the driver chose (kept per visit for the app run, visitStore.ts). TAKE_BACK: "Done delivering"
 * with fewer than ordered, or the R14 strip's Undo; it holds only while at least one is given. DELIVER: "Edit"
 * on the take-back notice; it holds even when every cylinder is given (to undo one).
 */
export type VisitPin = 'DELIVER' | 'TAKE_BACK';

/** b1208 (change 2): the reason for a short give, held on the phone until "Finish visit" sends it. */
export interface GiveShortHeld {
  reasonCode: GiveShortReason;
  note?: string;
}

/** Why fewer came back than expected (the take-back sheet's answer). */
export interface TakeBackShortAnswer {
  reasonCode: TakeBackShortReason;
  note?: string;
}

/** b1208: a cylinder handed over on the open visit (`progress.give.items`, oldest first): a Delivered row. */
export type GivenItem = StopProgressCylinder & { cylinderTypeId: UUID };

/** The visit's phase from the server alone: deliver until every cylinder is given, then take back. */
export function basePhaseOf(trip: TripDetail, stop: TripStop): VisitPhase {
  const order = orderOf(trip, stop);
  if (stop.status === 'DONE') return 'DONE';
  // The office stopped the trip before anything happened on it: nothing to bring back.
  if (trip.status === 'ABORTED') return 'CLOSED';
  if (stop.status === 'FAILED' || order?.status === 'FAILED') return 'NOT_DELIVERED';
  if (stop.status === 'CANCELLED' || order?.status === 'CANCELLED') return 'CANCELLED';
  if (!isTripOpen(trip)) return 'CLOSED';
  if (stop.status === 'PENDING') return 'DRIVE';
  return deliveryOf(stop)?.give.complete ? 'TAKE_BACK' : 'DELIVER';
}

/**
 * The visit's phase with the driver's pin (b1208 visit §2.6): only while delivering or taking back. DELIVER pinned
 * ("Edit") holds even when every cylinder is given; TAKE_BACK pinned holds only while at least one is given, so an
 * undo that leaves none given brings Deliver back (and "Could not deliver" with it). Without a pin (or against a
 * server without `features.partialDelivery`, which never pins): as before.
 */
export function visitPhase(trip: TripDetail, stop: TripStop, pin: VisitPin | null): VisitPhase {
  const base = basePhaseOf(trip, stop);
  if (base !== 'DELIVER' && base !== 'TAKE_BACK') return base;
  if (pin === 'DELIVER') return 'DELIVER';
  if (pin === 'TAKE_BACK' && (deliveryOf(stop)?.give.doneCount ?? 0) > 0) return 'TAKE_BACK';
  return base;
}

/** True when a TAKE_BACK pin no longer holds (nothing is given any more): the store drops it. */
export function pinLapsed(visit: DeliveryProgress | null, pin: VisitPin | null): boolean {
  return pin === 'TAKE_BACK' && (visit?.give.doneCount ?? 0) === 0;
}

/**
 * b1208 review (MOB-1): the R14 strip's Undo of the last cylinder given leaves none given, so the Take back pin lapses
 * and Deliver replaces Take back, with its own scan panel. The take-back panel then asks first while its reads aren't
 * saved (`RefusalAction.leavesStep`). An Undo that leaves one or more given stays on Take back.
 */
export function undoLeavesTakeBack(visit: DeliveryProgress | null): boolean {
  return (visit?.give.doneCount ?? 0) <= 1;
}

/**
 * The Deliver step's footer, "Done delivering" (b1208 visit §2.6): off at 0 given, with "{{count}} more to deliver"
 * above it; on from the first one. `short`: fewer than ordered, so pressing it asks why.
 */
export function doneDeliveringState(visit: DeliveryProgress): { enabled: boolean; left: number; short: boolean } {
  const given = visit.give.doneCount;
  const left = Math.max(0, visit.give.neededCount - given);
  return { enabled: given > 0, left, short: given > 0 && !visit.give.complete };
}

/**
 * The questions "Finish visit" asks, in order, one sheet at a time (U-19): GIVE while fewer than ordered were
 * given (and at least one) with no reason held on the phone; then TAKE_BACK while fewer came back than expected
 * (`takeBack.expected` is the server's effective expected, lowered by the fulls not given, U-12.6).
 */
export function finishQuestions(visit: DeliveryProgress, held: GiveShortHeld | null): ('GIVE' | 'TAKE_BACK')[] {
  const questions: ('GIVE' | 'TAKE_BACK')[] = [];
  const given = visit.give.doneCount;
  if (given > 0 && !visit.give.complete && !held) questions.push('GIVE');
  if (visit.takeBack.count < visit.takeBack.expected) questions.push('TAKE_BACK');
  return questions;
}

/** The finish's body: the held give reason only while short, the take-back reason only when asked. */
export function finishBody(
  visit: DeliveryProgress | null,
  held: GiveShortHeld | null,
  takeBackShort: TakeBackShortAnswer | null,
): { giveShort?: GiveShortHeld; takeBackShort?: TakeBackShortAnswer } {
  const body: { giveShort?: GiveShortHeld; takeBackShort?: TakeBackShortAnswer } = {};
  if (held && visit && !visit.give.complete) body.giveShort = held;
  if (takeBackShort) body.takeBackShort = takeBackShort;
  return body;
}

/** b1208: the Delivered list (oldest first); an older server sends none. */
export function givenItems(visit: DeliveryProgress | null): GivenItem[] {
  return visit?.give.items ?? [];
}

/** A visit row's label: the server's ("FAS 240225", "AG-C0042"), else the old number from the code (older server). */
export function cylinderLabel(item: Pick<StopProgressCylinder, 'code' | 'shortNo' | 'shortCode'>, distributorCode: string | null | undefined): string {
  return item.shortCode ?? shortCodeOf(item.code, item.shortNo, distributorCode);
}

/** A list row's key: the label (two makers' cylinders may share a serial, so never the code alone). */
export function cylinderKey(item: Pick<StopProgressCylinder, 'code' | 'shortCode'>): string {
  return item.shortCode ?? item.code;
}

/** Upper case without spaces and the separators people type ("FAS-240225" = "fas 240225"). */
function compact(text: string): string {
  return text.toUpperCase().replace(/[\s\-/:.#]+/g, '');
}

/**
 * True when a read names this given cylinder: its QR value or serial (the code), its label, or the serial typed
 * with a stamp word ("S.NO 240225"). Used to send the row's maker with the undo read, so a serial two makers share
 * never asks "Which maker?" for the cylinder the driver is holding (U-12.3).
 */
export function readNamesItem(code: string, item: Pick<StopProgressCylinder, 'code' | 'shortCode'>): boolean {
  const read = compact(code);
  if (!read) return false;
  if (read === compact(item.code)) return true;
  if (item.shortCode && read === compact(item.shortCode)) return true;
  const serial = normalizeSerial(code)?.norm;
  return !!serial && serial === normalizeSerial(item.code)?.norm;
}

/**
 * The read an undo sends (U-12.3): the read's own code and entry method, and its maker: the one picked on "Which
 * maker?", else the tapped row's when the read names that row's cylinder. Nothing else is added: the server undoes
 * whichever cylinder the read names, if it was given on this visit.
 */
export function undoRead(read: ScanRead, item: Pick<GivenItem, 'code' | 'shortCode' | 'makerId'> | null): ScanRead {
  const makerId = read.makerId ?? (item && item.makerId && readNamesItem(read.code, item) ? item.makerId : undefined);
  const sent: ScanRead = { scanId: read.scanId, code: read.code, entryMethod: read.entryMethod };
  if (makerId) sent.makerId = makerId;
  if (read.lat !== undefined && read.lng !== undefined) {
    sent.lat = read.lat;
    sent.lng = read.lng;
  }
  return sent;
}

/**
 * b1208 (U-12.3): the Deliver step's undo mode. A Delivered row's Undo never acts by itself: it enters the mode for
 * that row ("Scan AG-C0042 to put it back on the van." with Cancel), and the next read (camera or typed) is sent as
 * UNDO_HANDOVER. A recorded undo ends the mode; a refusal keeps it until Cancel; leaving the Deliver step ends it.
 */
export interface UndoMode {
  /** The tapped row. */
  item: GivenItem;
  /** Its label, for the strip. */
  label: string;
}

export type UndoEvent =
  | { type: 'enter'; item: GivenItem; label: string }
  | { type: 'cancel' }
  | { type: 'answered' }
  | { type: 'refused' }
  | { type: 'leave' };

/** The read mode's intent: a read made in undo mode is sent as this action. */
export const UNDO_INTENT = 'UNDO_HANDOVER';

export function undoModeReducer(mode: UndoMode | null, event: UndoEvent): UndoMode | null {
  switch (event.type) {
    case 'enter':
      return { item: event.item, label: event.label };
    case 'refused':
      return mode;
    case 'cancel':
    case 'answered':
    case 'leave':
      return null;
  }
}

/**
 * b1208 (U-19 step 6, confirm §2.7): "Customer's OK" follows a finished visit only while customer confirmation is
 * on (`features.confirmations`) and the server sent the visit's confirmation (`result.confirm`); otherwise the
 * visit shows "Visit done". An older server sends no `confirm`: no step.
 */
export function opensCustomerOk(confirmationsOn: boolean, result: { confirm?: StopConfirmDto | null } | null | undefined): boolean {
  return confirmationsOn && !!result?.confirm;
}
