import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AdminCylinderRowDto } from '@smartfleet/shared-types';
import { businessDate } from '@smartfleet/shared-utils';
import { QRCodeCanvas } from 'qrcode.react';
import { useTranslation } from 'react-i18next';
import { useAppConfig } from '../../hooks/useAppConfig';
import { formatDateTime } from '../../i18n/format';
import { Button, EmptyState, ErrorState, Field, FilterBar, FilterChips, InlineAlert, Table, ToggleChip, type TableColumn } from '../../ui';
import { useDistributors } from '../distributors/api';
import { useAdminCylinders } from './api';
import { DistributorPicker } from './pickers';
import { ADDED_CHOICES, allState, stickersFor, stickersQuery, toggleAll, toggleOne, type AddedChoice, type Sticker } from './stickers';
import './cylinders.css';

/** Cylinders just added on the Add tab, to print at once ("Print stickers for these"). */
export interface StickerPick {
  distributorId: string;
  ids: readonly string[];
}

/**
 * The stickers as printed (b1208 cylinders §8.1): one cell each, the QR holding the stamped serial, the label in
 * bold, the size and the distributor. It mounts at the end of the page's body and prints at once; on screen it
 * never shows, and while printing nothing else does (cylinders.css, `body.sf-printing`).
 */
export function StickerPrint({ stickers, onDone }: { stickers: readonly Sticker[]; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    document.body.classList.add('sf-printing');
    const finish = () => {
      document.body.classList.remove('sf-printing');
      done.current();
    };
    window.addEventListener('afterprint', finish, { once: true });
    // After the sheet has rendered.
    const timer = window.setTimeout(() => window.print(), 100);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('afterprint', finish);
      document.body.classList.remove('sf-printing');
    };
  }, []);
  return createPortal(
    <div className="sf-print-sheet">
      <div className="sf-stickers__grid">
        {stickers.map((sticker) => (
          <div key={sticker.id} className="sf-sticker">
            <QRCodeCanvas value={sticker.qr} size={120} includeMargin />
            <div className="sf-sticker__text">
              <div className="sf-sticker__label">{sticker.label}</div>
              <div>{sticker.size}</div>
              <div className="sf-sticker__owner">{sticker.distributor}</div>
            </div>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Stickers (b1208 cylinders §8.1, CYL-012): pick the distributor, then which cylinders: Added Today · Last 7 days ·
 * All, and "Typed in only" (on by default). Tick rows ("Select all" in the header) and print one sticker each. The
 * main button stays pressable: with nothing ticked it says "Tick the cylinders to print.". No money.
 */
export function StickersPage({ pick }: { pick: StickerPick | null }) {
  const { t } = useTranslation(['cylinders', 'common']);
  const { config } = useAppConfig();
  const distributors = useDistributors();
  const [distributorId, setDistributorId] = useState(pick?.distributorId ?? '');
  const [added, setAdded] = useState<AddedChoice>(pick ? 'today' : 'week');
  const [typedOnly, setTypedOnly] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(pick?.ids ?? []));
  const [pressed, setPressed] = useState(false);
  const [printing, setPrinting] = useState<Sticker[] | null>(null);

  // Only one distributor: it is the one.
  useEffect(() => {
    const only = distributors.data?.length === 1 ? distributors.data[0] : undefined;
    if (!distributorId && only) setDistributorId(only.id);
  }, [distributors.data, distributorId]);

  const today = businessDate(Date.now(), config.day);
  const params = stickersQuery({ distributorId, added, typedOnly }, today);
  const list = useAdminCylinders(params, Boolean(distributorId));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const stickers = stickersFor(rows, selected);
  const state = allState(rows, selected);

  const columns = useMemo<TableColumn<AdminCylinderRowDto>[]>(
    () => [
      {
        id: 'pick',
        header: (
          <input
            type="checkbox"
            className="sf-cylinders__check"
            aria-label={t('stickers.selectAll')}
            checked={state === 'all'}
            ref={(box) => {
              if (box) box.indeterminate = state === 'some';
            }}
            onChange={() => setSelected((current) => toggleAll(rows, current))}
          />
        ),
        cell: (row) => (
          <input
            type="checkbox"
            className="sf-cylinders__check"
            aria-label={t('stickers.pickRow', { label: row.label })}
            checked={selected.has(row.id)}
            onChange={() => setSelected((current) => toggleOne(current, row.id))}
          />
        ),
        width: 48,
        priority: 1,
      },
      { id: 'cylinder', header: t('stickers.columns.cylinder'), cell: (row) => <span className="sf-record-no">{row.label}</span>, priority: 1 },
      { id: 'size', header: t('stickers.columns.size'), cell: (row) => row.sizeLabel, priority: 1 },
      { id: 'added', header: t('stickers.columns.added'), cell: (row) => formatDateTime(row.addedAt), priority: 2 },
    ],
    [rows, selected, state, t],
  );

  const print = () => {
    setPressed(true);
    if (stickers.length === 0) return;
    setPrinting(stickers);
  };

  return (
    <div className="sf-cylinders__tab">
      <FilterBar>
        <DistributorPicker
          distributors={distributors.data ?? []}
          value={distributorId}
          onChange={(id) => {
            setDistributorId(id);
            setSelected(new Set());
          }}
          label={t('stickers.distributor')}
          placeholder={t('stickers.pickDistributor')}
        />
        <Field label={t('stickers.added')}>
          <FilterChips<AddedChoice>
            options={ADDED_CHOICES.map((choice) => ({ value: choice, label: t(`stickers.addedChoices.${choice}`) }))}
            value={added}
            onChange={setAdded}
          />
        </Field>
        <ToggleChip label={t('stickers.typedOnly')} pressed={typedOnly} onChange={setTypedOnly} />
      </FilterBar>

      {distributors.isError && !distributors.data ? (
        // The distributors didn't load: Try again, never "pick a distributor" from an empty list.
        <ErrorState compact error={distributors.error} onRetry={() => void distributors.refetch()} retrying={distributors.isFetching} />
      ) : !distributorId ? (
        <EmptyState compact title={t('stickers.needDistributor')} />
      ) : (
        <Table<AdminCylinderRowDto>
          caption={t('stickers.caption')}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          state={list.isPending ? 'loading' : list.isError && !list.data ? 'error' : 'ready'}
          empty={<EmptyState compact title={t('stickers.empty')} />}
          error={<ErrorState compact error={list.error} title={t('stickers.loadFailed')} onRetry={() => void list.refetch()} retrying={list.isFetching} />}
          footer={
            list.hasNextPage ? (
              <Button variant="ghost" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
                {t('common:actions.loadMore')}
              </Button>
            ) : null
          }
        />
      )}

      <div className="sf-cylinders__actions">
        {pressed && stickers.length === 0 ? <InlineAlert tone="warning">{t('stickers.pickFirst')}</InlineAlert> : null}
        <Button variant="primary" onClick={print} disabled={!distributorId} disabledReason={distributorId ? undefined : t('stickers.needDistributor')}>
          {stickers.length > 0 ? t('stickers.print', { count: stickers.length }) : t('stickers.printNone')}
        </Button>
      </div>

      {printing ? <StickerPrint stickers={printing} onDone={() => setPrinting(null)} /> : null}
    </div>
  );
}
