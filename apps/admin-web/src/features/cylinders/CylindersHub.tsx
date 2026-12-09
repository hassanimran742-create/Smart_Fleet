import { useState } from 'react';
import { getRouteApi } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { CYLINDERS_TABS, type CylindersTab } from '../../app/search';
import { LegacyScreen } from '../../app/legacy';
import { PageHeader, Tabs } from '../../ui';
import { AddCylindersPage } from './AddCylindersPage';
import { MakersPage } from './MakersPage';
import { StickersPage, type StickerPick } from './StickersPage';
import './cylinders.css';

const route = getRouteApi('/cylinders');

/** The tab a link opens without `?tab=`. */
const DEFAULT_TAB: CylindersTab = 'stock';

/** The words of each tab (`nav:tabs.*`). */
const TAB_LABELS = {
  stock: 'cylinderStock',
  add: 'cylinderAdd',
  stickers: 'cylinderStickers',
  makers: 'cylinderMakers',
} as const satisfies Record<CylindersTab, string>;

/**
 * Cylinders & labels (`/cylinders?tab=`, b1208 change 8, cylinders §8.1): In stores (the stock of every store and van,
 * the legacy screen without its "Add stock" tab) · Add cylinders · Stickers · Makers. An old `?tab=labels` link opens
 * Stickers. "Print stickers for these" on Add cylinders opens Stickers with them ticked. One main button per tab: Add
 * N cylinders / Print N stickers / Add maker. No money. Only the open tab is mounted: the Add cylinders form is kept
 * outside it (`addDraft.ts`, b1208 review RV-WEB-5), so "Manage makers" and the other tabs never lose typed rows.
 */
export function CylindersHub() {
  const { t } = useTranslation('nav');
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const tab = search.tab ?? DEFAULT_TAB;
  const [pick, setPick] = useState<StickerPick | null>(null);

  const select = (next: CylindersTab) => {
    void navigate({ search: (prev) => ({ ...prev, tab: next === DEFAULT_TAB ? undefined : next }), replace: true });
  };

  return (
    <div className="sf-cylinders">
      <PageHeader title={t('pages.cylinders')} />
      <Tabs
        label={t('pages.cylinders')}
        items={CYLINDERS_TABS.map((id) => ({ id, label: t(`tabs.${TAB_LABELS[id]}`) }))}
        value={tab}
        onChange={select}
      />
      {tab === 'stock' ? <LegacyScreen name="InventoryScreen" /> : null}
      {tab === 'add' ? (
        <AddCylindersPage
          onManageMakers={() => select('makers')}
          onPrint={(distributorId, ids) => {
            setPick({ distributorId, ids });
            select('stickers');
          }}
        />
      ) : null}
      {tab === 'stickers' ? <StickersPage key={pick ? pick.ids.join(',') : 'list'} pick={pick} /> : null}
      {tab === 'makers' ? <MakersPage /> : null}
    </div>
  );
}
