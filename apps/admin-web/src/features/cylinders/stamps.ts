import type { CylinderHistoryDto } from '@smartfleet/shared-types';
import { normalizeSerial, parseTareKg } from '@smartfleet/shared-utils';
import type { CylinderStampsInput } from '@smartfleet/shared-validation';
import i18n from '../../i18n';
import { testMonthOf } from './paste';

/**
 * "Add stamps…" and "Fix stamps…" on Find cylinder (b1208 change 8, cylinders §8.2): the maker, the stamped serial
 * (S.NO), the test month (T.D), the tare (T.W) and, only while the cylinder is in a store, its size. Fixing stamps
 * already set needs "Why?" (the office's reason, audited). No React or HTTP here.
 */

/** The drawer's fields, as typed. */
export interface StampsForm {
  makerId: string;
  serial: string;
  month: string;
  year: string;
  tare: string;
  cylinderTypeId: string;
  reason: string;
}

/** What the drawer starts with: the stamps there are, else empty (an old cylinder's stored serial is not its stamp). */
export function stampsFormOf(history: CylinderHistoryDto): StampsForm {
  const stamps = history.cylinder.stamps;
  const fixing = Boolean(stamps && !stamps.needsStamps && stamps.maker);
  const [year = '', month = ''] = (fixing ? (stamps?.testDate ?? '') : '').split('-');
  return {
    makerId: fixing ? (stamps?.maker?.id ?? '') : '',
    serial: fixing ? (stamps?.serial ?? '') : '',
    month,
    year,
    tare: fixing && stamps?.tareKg !== null && stamps?.tareKg !== undefined ? String(stamps.tareKg) : '',
    cylinderTypeId: history.cylinder.size.id,
    reason: '',
  };
}

/** True when the drawer fixes stamps already set (then "Why?" is needed). */
export function isFixing(history: CylinderHistoryDto): boolean {
  const stamps = history.cylinder.stamps;
  return Boolean(stamps && !stamps.needsStamps && stamps.maker);
}

/** The size can change only while the cylinder is in a store. */
export function sizeEditable(history: CylinderHistoryDto): boolean {
  return history.holder.type === 'STORE';
}

/** The office's reason when it fixes stamps: 5–300 characters. */
export const STAMPS_REASON_MIN = 5;

export type StampsField = 'makerId' | 'serial' | 'testDate' | 'tareKg' | 'reason';

/** What to fix before saving, by field, in words. */
export function stampsProblems(form: StampsForm, fixing: boolean): Partial<Record<StampsField, string>> {
  const t = i18n.t;
  const problems: Partial<Record<StampsField, string>> = {};
  if (!form.makerId) problems.makerId = t('cylinders:stamps.errors.maker');
  if (!normalizeSerial(form.serial)) problems.serial = t('cylinders:stamps.errors.serial');
  if (!testMonthOf(form.month, form.year)) problems.testDate = t('cylinders:stamps.errors.testDate');
  if (parseTareKg(form.tare) === null) problems.tareKg = t('cylinders:stamps.errors.tare');
  if (fixing && form.reason.trim().length < STAMPS_REASON_MIN) problems.reason = t('cylinders:stamps.errors.why');
  return problems;
}

/** `PATCH /cylinders/:id/stamps`: the size only when it changes, the reason only when fixing. */
export function stampsBody(form: StampsForm, history: CylinderHistoryDto, fixing: boolean): CylinderStampsInput {
  return {
    makerId: form.makerId,
    serial: form.serial.trim(),
    testDate: testMonthOf(form.month, form.year) ?? '',
    tareKg: parseTareKg(form.tare) ?? Number.NaN,
    ...(form.cylinderTypeId && form.cylinderTypeId !== history.cylinder.size.id ? { cylinderTypeId: form.cylinderTypeId } : {}),
    ...(fixing ? { reason: form.reason.trim() } : {}),
  };
}
