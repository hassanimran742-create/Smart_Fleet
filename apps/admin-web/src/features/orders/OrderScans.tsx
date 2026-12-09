import { Link } from '@tanstack/react-router';
import type { ConfirmationView, OrderDto, ReturnState, TripDetailDto } from '@smartfleet/shared-types';
import { formatNo } from '@smartfleet/shared-utils';
import { useTranslation } from 'react-i18next';
import { KeyValueList } from '../../ui';
import { whenText } from './format';
import { MANUAL_RETURN_STATES, orderDistributorCode } from './manual';
import { expectedLine, expectedOf, givenLine, hadNoneOpen, loadCounts, visitProgressOf } from './visitLines';

/** One state's taken-back lines: each labelled cylinder by number, then the unlabelled counts. */
interface TakenBackGroup {
  state: ReturnState;
  lines: string[];
}

export interface OrderScansProps {
  order: OrderDto;
  trip: TripDetailDto | undefined;
  /** The customer's confirmation view: what was taken back, when the trip can't be read. */
  answer: ConfirmationView | undefined;
}

/**
 * The Cylinders section's Inc 2 lines (UX_ADMIN §3.2, Inc 2/3 spec §3.2), from the scans: "Loaded 3 of 5
 * · 10:40 am · Kashif" while the van loads or is on the way; "Delivered" with one row per cylinder
 * ("AG-C0001 · 11.8 kg", the order's own visit list); and "Taken back" grouped Empty, Part-filled and Full,
 * each labelled cylinder by number and "No label · 1 × 11.8 kg" in its state's group, with "2 expected".
 * Without the visit list, the trip's progress (per size) or the customer link's record stands in. Read
 * only: the scans are the record (ADR-13).
 *
 * b1208: the load line counts the order's own cylinders (trips §2.8), not the trip's; after a short delivery
 * "2 of 3 given · Customer didn't need them" follows the Delivered rows, the count reads "3 expected · Customer
 * had none" and, while that problem is open, "Open problem" links to Customer problems (visit §2.8). Labels come
 * in `shortCode` ("FAS 240225").
 */
export function OrderScans({ order, trip, answer }: OrderScansProps) {
  const { t } = useTranslation('orders');
  const visit = visitProgressOf(trip, order.id);
  const code = orderDistributorCode(order);
  const result = order.visitResult ?? null;
  const expected = expectedOf(order, visit?.takeBack.expected);

  const counts = loadCounts(order);
  const loadedAt = order.loadStartedAt ?? order.onTheWayAt;
  const loaded =
    counts && loadedAt && order.trip
      ? t('scans.loaded', { done: counts.done, total: counts.total, time: whenText(loadedAt), driver: order.trip.driver.name })
      : null;

  // Delivered: one row per cylinder from the order's own visit list (`OrderDto.visit`); without it,
  // one line per size from the trip's progress.
  const numbered = order.visit?.given ?? [];
  const delivered =
    numbered.length > 0
      ? numbered.map((cylinder) => t('scans.deliveredItem', { no: cylinder.shortCode, size: cylinder.sizeLabel }))
      : visit && visit.give.doneCount > 0
        ? visit.give.lines
            .filter((line) => line.done > 0)
            .map((line) =>
              line.done >= line.needed
                ? t('scans.deliveredLine', { count: line.done, size: line.sizeLabel })
                : t('scans.deliveredShort', { size: line.sizeLabel, done: line.done, total: line.needed }),
            )
        : [];

  let groups: TakenBackGroup[] = [];
  const own = order.visit;
  if (own && (own.takenBack.length > 0 || own.unlabelled.length > 0)) {
    groups = MANUAL_RETURN_STATES.map((state) => ({
      state,
      lines: [
        ...own.takenBack
          .filter((item) => item.state === state)
          .map((item) => t('scans.takenBackItem', { no: item.shortCode, size: item.sizeLabel })),
        ...own.unlabelled
          .filter((item) => item.state === state && item.count > 0)
          .map((item) => t('scans.noLabel', { count: item.count, size: item.sizeLabel })),
      ],
    }));
  } else if (visit) {
    groups = MANUAL_RETURN_STATES.map((state) => ({
      state,
      lines: [
        ...visit.takeBack.items
          .filter((item) => item.state === state)
          .map((item) =>
            t('scans.takenBackItem', {
              // b1208: the label ("FAS 240225"); an older server sends only the number or the QR value.
              no: item.shortCode ?? (item.shortNo !== null ? formatNo(code, 'CYLINDER', item.shortNo) : item.code),
              size: item.sizeLabel,
            }),
          ),
        ...visit.takeBack.unlabelled
          .filter((item) => item.state === state && item.count > 0)
          .map((item) => t('scans.noLabel', { count: item.count, size: item.sizeLabel })),
      ],
    }));
  } else if (answer && order.stage === 'DELIVERED') {
    // The trip couldn't be read: the confirmation's record of the visit says what came back.
    groups = MANUAL_RETURN_STATES.map((state) => ({
      state,
      lines: answer.takenBack
        .filter((item) => item.state === state)
        .map((item) =>
          item.unlabelled
            ? t('scans.noLabel', { count: item.count, size: item.size })
            : t('scans.takenBackLine', { count: item.count, size: item.size }),
        ),
    }));
  }
  groups = groups.filter((group) => group.lines.length > 0);
  const short = givenLine(result);
  const expectedWords = expectedLine(expected, result);
  const problemOpen = hadNoneOpen(result);
  const showTakenBack = groups.length > 0 || Boolean(result?.takeBackShort) || (expected > 0 && Boolean(visit ?? own ?? result));

  if (!loaded && delivered.length === 0 && !short && !showTakenBack) return null;

  return (
    <div className="sf-order__scans">
      {loaded ? <p className="sf-orders__muted">{loaded}</p> : null}
      {delivered.length > 0 ? (
        <p className="sf-order__line">
          <span className="sf-order__strong">{t('scans.delivered')}</span>
          {numbered.length > 0 ? (
            <span className="sf-order__lines-stack">
              {delivered.map((line, index) => (
                <span key={index}>{line}</span>
              ))}
            </span>
          ) : (
            <span>{delivered.join(', ')}</span>
          )}
        </p>
      ) : null}
      {short ? <p className="sf-orders__muted">{short}</p> : null}
      {showTakenBack ? (
        <div className="sf-order__taken-back">
          <p className="sf-order__line">
            <span className="sf-order__strong">{t('scans.takenBack')}</span>
            {expectedWords ? <span className="sf-orders__muted">{expectedWords}</span> : null}
            {problemOpen ? (
              <Link to="/problems" className="sf-order__link">
                {t('scans.openProblem')}
              </Link>
            ) : null}
          </p>
          {groups.length > 0 ? (
            <KeyValueList
              compact
              items={groups.map((group) => ({
                id: group.state,
                label: t(`manual.state.${group.state}`),
                value: (
                  <span className="sf-order__lines-stack">
                    {group.lines.map((line, index) => (
                      <span key={index}>{line}</span>
                    ))}
                  </span>
                ),
              }))}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
