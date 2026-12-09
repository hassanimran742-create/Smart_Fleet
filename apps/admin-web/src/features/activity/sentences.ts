import type { AuditLogDto } from '@smartfleet/shared-types';
import type { ActivityArea } from '../../app/search';
import { translateDynamic } from '../../i18n';
import { actionInWords, activityParams, activityWhy } from '../../ui';
import { formatSettingValue, isSettingKey, settingLabel } from '../settings/values';

/**
 * The Activity log's sentences (UX_ADMIN §2.9), read from `activity:<action>` (i18n/en/activity.ts).
 *
 * The shared `activitySentence(row)` in src/ui renders a row with its own diff fields only. The page knows
 * more, so it adds it here: the distributor's name for rows that carry only its id (the `_log` variants),
 * a setting's label and its values in words, and which result the nightly wallet check had. It never shows
 * a code, a key name or an id: a sentence that would leave a placeholder or a key path falls back to the
 * action in words.
 */

export interface ActivityContext {
  /** The business name of a distributor id, when the page has loaded the distributors. */
  distributorName?: (distributorId: string) => string | undefined;
}

/** The context variant that adds the distributor's name (`topup.approve_log`). */
const LOG_CONTEXT = 'log';

/** Left-over template syntax or a nested key path: the row lacks a field its sentence needs. */
const UNFILLED = /\{\{|\$t\(|(?:^|[\s(“])(?:parts|reasons)\./;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Params = Record<string, string | number | boolean>;

/** `setting.update` `{ key, from, to }`: the label, and both values when they have words. */
function settingParams(row: AuditLogDto, params: Params): Params {
  const diff = isRecord(row.diff) ? row.diff : {};
  const key = diff.key;
  if (!isSettingKey(key)) return params;
  const from = formatSettingValue(key, diff.from);
  const to = formatSettingValue(key, diff.to);
  const setting = settingLabel(key);
  if (from !== null && to !== null) return { ...params, setting, from, to, context: 'values' };
  return { ...params, setting, context: 'named' };
}

/** `wallet.check` `{ checked, mismatches }`: "all match", or how many don't. */
function walletCheckParams(params: Params): Params {
  const checked = typeof params.checked === 'number' ? params.checked : null;
  const mismatches = typeof params.mismatches === 'number' ? params.mismatches : null;
  if (checked === null || mismatches === null) return params;
  return mismatches === 0
    ? { ...params, context: 'clean', count: checked }
    : { ...params, context: 'mismatch', count: mismatches };
}

/**
 * Inc 2 rows about one order: the customer's answer, a new link, a sorted problem; b1208: a visit that ended
 * without the customer's answer, and a no-answer problem that closed itself; b1208 review (SRV-5): a number on the
 * link that now counts by the customer's current numbers.
 */
const ORDER_NUMBER_ACTIONS: ReadonlySet<string> = new Set([
  'confirmation.answer',
  'confirmation.new_link',
  'case.resolve',
  'confirmation.no_answer',
  'case.auto_resolve',
  'confirmation.recipient_kind',
]);

/**
 * b1208: the variant of an order-numbered row that says more than `_order`: how the customer answered (a text
 * reply, another person, a test reply; contacts §2.16), an expired link opened again (U-25), and how a no-answer
 * mark came (the trip-end net, the link running out).
 */
function orderVariant(row: AuditLogDto): string {
  const diff = isRecord(row.diff) ? row.diff : {};
  switch (row.action) {
    case 'confirmation.answer':
      if (diff.simulated === true) return 'test';
      if (diff.by === 'OTHER') return 'other';
      return diff.source === 'SMS_REPLY' ? 'text' : 'order';
    case 'confirmation.new_link':
      return diff.reopened === true ? 'reopened' : 'order';
    case 'confirmation.no_answer':
      if (diff.source === 'TRIP_FINISHED') return 'tripEnd';
      return diff.source === 'LINK_EXPIRED' ? 'expired' : 'order';
    default:
      return 'order';
  }
}

/**
 * The order's number for those rows: the row's `no` when the API writes one, else the customer's link
 * label ("link:AG-0001", the actor of an answer). With it the sentence names the order (`_order`, or the
 * b1208 variant of `orderVariant`).
 */
function orderNumberParams(row: AuditLogDto, params: Params): Params {
  const fromLink = /^link:(.+)$/.exec(row.actor.label ?? '')?.[1];
  const no = typeof params.no === 'string' && params.no ? params.no : fromLink;
  return no ? { ...params, no, context: orderVariant(row) } : params;
}

/**
 * b1208: rows whose sentence depends on what the diff says, not on the distributor: a typed undo, a saved person
 * again, stamps fixed (they were there before), a maker archived or restored (cylinders §8.4, contacts §2.16).
 */
function b1208Params(row: AuditLogDto, params: Params): Params | null {
  const diff = isRecord(row.diff) ? row.diff : {};
  switch (row.action) {
    case 'order.handover_undo':
      return diff.entryMethod === 'TYPED' ? { ...params, context: 'typed' } : params;
    case 'client.contact_add':
      return diff.revived === true ? { ...params, context: 'revived' } : params;
    case 'cylinders.stamps': {
      const before = isRecord(diff.before) ? diff.before : {};
      return typeof before.maker === 'string' && before.maker ? { ...params, context: 'fix' } : params;
    }
    case 'cylinder_maker.update': {
      const after = isRecord(diff.after) ? diff.after : {};
      if (after.isActive === false) return { ...params, context: 'archive' };
      if (after.isActive === true) return { ...params, context: 'restore' };
      return params;
    }
    default:
      return null;
  }
}

/** The template params of a row, with what the page adds. */
function sentenceParams(row: AuditLogDto, context: ActivityContext): Params {
  let params: Params = { ...activityParams(row) };
  if (ORDER_NUMBER_ACTIONS.has(row.action)) return orderNumberParams(row, params);
  const own = b1208Params(row, params);
  if (own) return own;
  if (row.action === 'setting.update') params = settingParams(row, params);
  else if (row.action === 'wallet.check') params = walletCheckParams(params);
  else if (params.distributor !== undefined) params = { ...params, context: LOG_CONTEXT };
  else if (row.distributorId) {
    // Rows that don't carry the distributor's name (orders, older money rows) get it from the page.
    const name = context.distributorName?.(row.distributorId);
    if (name) params = { ...params, distributor: name, context: LOG_CONTEXT };
  }
  return params;
}

/** One plain sentence for an audit row; an action without a sentence shows as its code in words. */
export function activityLine(row: AuditLogDto, context: ActivityContext = {}): string {
  if (!row.action.includes('.')) return actionInWords(row.action);
  const text = translateDynamic(`activity:${row.action}`, sentenceParams(row, context));
  if (!text || UNFILLED.test(text)) return actionInWords(row.action);
  return text;
}

/** The Why column: the shared rule of `<ActivityList />` (what was typed, or the reason code in words). */
export { activityWhy };

/** The record a row opens (website spec W40): an order, a top-up, a distributor, or a wallet for its money rows. */
export type ActivityTarget =
  | { kind: 'order'; id: string }
  | { kind: 'topup'; id: string }
  | { kind: 'distributor'; id: string }
  | { kind: 'wallet'; id: string };

/** Which record a row is about, from its `resourceType` (the API writes "Order" and "order" alike); null for the rest. */
export function activityTarget(row: AuditLogDto): ActivityTarget | null {
  const id = row.resourceId;
  if (!id) return null;
  switch (row.resourceType.toLowerCase()) {
    case 'order':
      return { kind: 'order', id };
    case 'payment':
      return { kind: 'topup', id };
    case 'distributor':
      // A wallet correction is written against the distributor: it opens the wallet it changed.
      return row.action.startsWith('wallet.') ? { kind: 'wallet', id } : { kind: 'distributor', id };
    default:
      return null;
  }
}

/** The actions behind each "What" filter (UX_ADMIN §2.9), by their prefix. */
const AREA_PREFIXES: { readonly [A in ActivityArea]: readonly string[] } = {
  money: ['topup.', 'wallet.', 'price.'],
  orders: ['order.', 'trip.', 'refill.', 'cylinders.', 'custody.', 'confirmation.', 'case.', 'day.'],
  expenses: ['expense.', 'expense_type.'],
  // b1208 (cylinders §8.4): the makers are set-up data, as zones are.
  settings: ['setting.', 'zone.', 'pilot.', 'cylinder_maker.'],
  people: ['user.', 'distributor.', 'driver.', 'client.'],
};

/** Which "What" filter an action belongs to; null for an action the filters don't name. */
export function areaOf(action: string): ActivityArea | null {
  for (const area of Object.keys(AREA_PREFIXES) as ActivityArea[]) {
    if (AREA_PREFIXES[area].some((prefix) => action.startsWith(prefix))) return area;
  }
  return null;
}
