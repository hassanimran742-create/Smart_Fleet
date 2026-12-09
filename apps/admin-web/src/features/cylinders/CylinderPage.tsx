import { useMemo, useState } from 'react';
import { getRouteApi } from '@tanstack/react-router';
import { SearchX, UserRound } from 'lucide-react';
import type { CylinderHistoryDto } from '@smartfleet/shared-types';
import { useTranslation } from 'react-i18next';
import { errorDetails, toApiError } from '../../api/errors';
import { useNow } from '../../hooks/useNow';
import { Button, EmptyState, ErrorState, KeyValueList, PageHeader, Skeleton, SkeletonText, StatusChip, Timeline, type TimelineItem } from '../../ui';
import { useDistributors } from '../distributors/api';
import { useCylinderHistory } from './api';
import { lookupCodes } from './code';
import { FindCylinderBox } from './FindCylinderBox';
import { cylinderTitle, hasStamps, historyLine, holderLine, ownerLine, stampsNone, stampsRows } from './history';
import { PickMakerChoice } from './PickMakerChoice';
import { StampsDrawer } from './StampsDrawer';
import { StickerPrint } from './StickersPage';
import { stickerOf } from './stickers';
import './cylinders.css';

const route = getRouteApi('/cylinders/find/$number');

/** The moves, oldest first, each with when and who. */
function historyItems(history: CylinderHistoryDto): TimelineItem[] {
  return history.events.map((event, index) => ({
    id: `${event.at}-${index}`,
    title: historyLine(event, history.events.slice(0, index)),
    at: event.at,
    meta: event.actor.name,
    tone: event.action === 'DELIVERED' ? 'success' : event.action === 'ADJUSTED' ? 'warning' : 'neutral',
  }));
}

/**
 * The Stamps section (b1208 change 8, cylinders §8.2): Maker, Serial (S.NO), Test date (T.D), Tare weight (T.W); an
 * old cylinder reads "No stamps yet · Old label AG-C0042". "Add stamps…" (old) or "Fix stamps…" (with stamps), and
 * "Print sticker" (with stamps: one sticker, its QR holding the serial).
 */
function StampsSection({ history, onEdit, onPrint }: { history: CylinderHistoryDto; onEdit: () => void; onPrint: () => void }) {
  const { t } = useTranslation('cylinders');
  const stamps = history.cylinder.stamps;
  // An older server sends no stamps: nothing to show or change here.
  if (!stamps) return null;
  const rows = stampsRows(stamps);
  const none = stampsNone(stamps, history.cylinder.shortCode);
  const stamped = hasStamps(stamps);
  return (
    <section className="sf-cylinder__stamps" aria-labelledby="cylinder-stamps">
      <h2 id="cylinder-stamps" className="sf-cylinder__heading">
        {t('stamps.title')}
      </h2>
      {rows.length > 0 ? <KeyValueList items={rows.map((row) => ({ id: row.id, label: row.label, value: row.value }))} /> : null}
      {none ? <p className="sf-cylinder__muted">{none}</p> : null}
      <div className="sf-cylinders__actions sf-cylinders__actions--start">
        {stamped ? (
          <>
            <Button onClick={onPrint}>{t('stamps.printSticker')}</Button>
            <Button variant="ghost" onClick={onEdit}>
              {t('stamps.fix')}
            </Button>
          </>
        ) : (
          <Button onClick={onEdit}>{t('stamps.add')}</Button>
        )}
      </div>
    </section>
  );
}

function CylinderView({ history, onLabel }: { history: CylinderHistoryDto; onLabel: (label: string) => void }) {
  const { t } = useTranslation('cylinders');
  const now = useNow(60_000);
  const items = useMemo(() => historyItems(history), [history]);
  const [editing, setEditing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const responsible = history.holder.responsible;
  const sticker =
    history.cylinder.stamps && history.cylinder.distributor
      ? stickerOf({
          id: history.cylinder.id,
          label: history.cylinder.shortCode ?? history.cylinder.code,
          sizeLabel: history.cylinder.size.label,
          stamps: history.cylinder.stamps,
          distributor: history.cylinder.distributor,
        })
      : null;
  return (
    <div className="sf-cylinder">
      <section className="sf-cylinder__now">
        <p className="sf-cylinder__holder">{holderLine(history, now)}</p>
        <p className="sf-cylinder__line">
          <UserRound aria-hidden size={16} />
          <span>{responsible ? t('responsible', { name: responsible.name }) : t('responsibleNone')}</span>
        </p>
        {responsible ? <p className="sf-cylinder__muted">{t('responsibleHint')}</p> : null}
      </section>
      <StampsSection history={history} onEdit={() => setEditing(true)} onPrint={() => setPrinting(true)} />
      <section className="sf-cylinder__history" aria-labelledby="cylinder-history">
        <h2 id="cylinder-history" className="sf-cylinder__heading">
          {t('historyTitle')}
        </h2>
        {items.length > 0 ? <Timeline items={items} /> : <p className="sf-cylinder__muted">{t('historyEmpty')}</p>}
      </section>
      {editing ? <StampsDrawer history={history} onClose={() => setEditing(false)} onSaved={onLabel} /> : null}
      {printing && sticker ? <StickerPrint stickers={[sticker]} onDone={() => setPrinting(false)} /> : null}
    </div>
  );
}

/**
 * Find cylinder (`/cylinders/find/$number`, UX_ADMIN §3.5): the number, size, owner and state, where it
 * is now ("With Sana · AG-0142 · since 10:58 am"), the responsible driver, and every move in plain words
 * (`GET /cylinders/:code/history`). The header keeps a search box, so the next number is one Enter away.
 *
 * b1208 (change 8, cylinders §8.2): the title is the label ("FAS 240225 · 11.8 kg") and the owner line the
 * cylinder's distributor; the Stamps section with "Add stamps…" / "Fix stamps…" and "Print sticker"; a serial two
 * makers share asks "Which maker?" with a button per maker. A bare number is read as typed, then as an old number of
 * the only distributor.
 */
export function CylinderPage() {
  const { t } = useTranslation(['cylinders', 'common', 'nav']);
  const { number } = route.useParams();
  const navigate = route.useNavigate();
  const distributors = useDistributors();
  const only = distributors.data?.length === 1 ? (distributors.data[0]?.code ?? null) : null;
  const fallbacks = lookupCodes(number, only).filter((code) => code !== number);
  const query = useCylinderHistory(number, fallbacks);
  const history = query.data;
  const failed = !history && query.isError;
  const notFound = failed && toApiError(query.error).is('NOT_FOUND');
  const pick = failed ? errorDetails(query.error, 'CYLINDER_PICK_MAKER') : null;

  // Not found or not loaded: the page's own name, with what was searched in the empty state below.
  const title = history ? (
    cylinderTitle(history, number)
  ) : query.isPending ? (
    <Skeleton width={200} height="1.2em" />
  ) : (
    t('nav:pages.findCylinder')
  );
  const state = history?.cylinder.state;

  return (
    <div className="sf-cylinder-page">
      <PageHeader
        back={null}
        title={title}
        chip={state ? <StatusChip kind="cylinder" value={state} /> : null}
        subtitle={history ? (ownerLine(history) ?? undefined) : undefined}
        secondaryActions={<FindCylinderBox tone="page" className="sf-cylinder-page__find" />}
      />
      {query.isPending ? (
        <SkeletonText lines={6} />
      ) : pick ? (
        <PickMakerChoice serial={pick.serial} makers={pick.makers} />
      ) : notFound ? (
        <EmptyState icon={SearchX} title={t('page.notFound', { no: number })} body={t('page.notFoundHint')} />
      ) : !history ? (
        <ErrorState error={query.error} title={t('page.loadFailed')} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        // After its stamps are saved the page follows the cylinder's label: a fixed maker or serial changes it.
        <CylinderView
          history={history}
          onLabel={(label) => {
            if (label !== number) void navigate({ to: '/cylinders/find/$number', params: { number: label }, replace: true });
          }}
        />
      )}
    </div>
  );
}
