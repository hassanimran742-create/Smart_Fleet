import { useCallback, useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type {
  CaseDto,
  DistributorDriversDto,
  DistributorHomeDto,
  OrderDto,
  Page,
  PaymentDto,
  StoreIncomingDto,
  WalletSummary,
} from '@smartfleet/shared-types';
import { formatIsoDay } from '@smartfleet/shared-utils';
import type { ApiError } from '../../api/errors';
import { POLL_MS, qk } from '../../api/keys';
import { useAppConfig, useOfficeContact } from '../../hooks/useAppConfig';
import { useFocusedInterval } from '../../hooks/useFocusedInterval';
import {
  Button,
  Card,
  colors,
  Icon,
  ListRow,
  MoneyText,
  radius,
  Screen,
  Skeleton,
  SkeletonList,
  sizes,
  space,
  StatusChip,
  Text,
  useNoConnection,
  type IconName,
} from '../../ui';
import type { DayEndTarget } from './dayend/dayEndModel';
import { useDayEndDue } from './dayend/useDayEndDue';
import { homeDriversLine } from './drivers/driversModel';
import { cylindersComing } from './receive/receiveModel';
import { fetchHome, fetchMyCases, fetchMyTopups, fetchShopDrivers, fetchStoreIncoming } from './shared/api';
import { isPositivePaisa } from './shared/format';
import { shopKeys } from './shared/keys';
import { useShopNavigation } from './shared/navigation';
import { OrderRow } from './shared/OrderRow';
import { useClients, useOrderPages } from './shared/queries';
import { usePullRefresh, useRefetchOnReturn } from './shared/refresh';
import { savedAtText } from './shared/StaleNotice';
import { oldestNeedingScreenshot } from './topup/proofModel';

/** Home shows at most this many active orders; "+n more" opens My orders (shop spec §D item 6). */
const ACTIVE_ROWS = 3;

/**
 * S2 Home (UX_MOBILE §4; shop spec §D). The header greets the shop. The wallet card: the balance
 * (never "Rs 0" while loading) with "Low balance" when the server flags it, "Saved 11:08 am" when the
 * data is old, "Being checked" above Rs 0, and Add money. A new shop gets "Get started". Then the
 * status rows, each only while its feature is on (Inc 2/3 spec §2.1): the red customer problems row
 * first, then Receive from driver with what is coming back (polled with `store.incoming`), then the
 * Day-end sheet, naming the day that waits for the shop (red when the office sent it back) or today's
 * state, and opening that day. Then the tiles (My orders with its count, Customers, History, Refills,
 * Cylinders), up to three active orders, and "New order" as the one main button, or "Call office" while
 * the store isn't set up.
 *
 * b1208: the problems row counts every kind (`/alerts/mine?type=CASES`) and no longer waits for
 * `features.confirmations` ("Customer had none" needs no confirmation); one problem opens its order, more
 * open S15. The wallet card's row reads "Screenshot needed" while a top-up waits for its screenshot, and
 * opens the oldest one (change 9). A fifth tile, Cylinders (change 8); Refills takes the `fuel` icon.
 *
 * [launch] "Your drivers" sits between the problems and Receive, only while a driver has the shop's work (an order
 * from the office's assignment, a refill on the road; `/distributor/drivers`): it names them in bold brand text
 * ("Kashif and Imran") and opens S23.
 */
export function DistributorHomeScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const office = useOfficeContact();
  const { config } = useAppConfig();
  const home = useQuery<DistributorHomeDto, ApiError>({ queryKey: qk.home, queryFn: fetchHome });
  const data = home.data;
  const activeCount = data?.orders.active ?? 0;

  // The active rows share My orders' list and poll with it while Home is focused (only when there are any).
  const poll = useFocusedInterval(POLL_MS.ordersList, activeCount > 0);
  const active = useOrderPages('active', { refetchInterval: poll, enabled: activeCount > 0 });
  // "Get started" asks for the customers only when nothing is under way, so most shops never fetch it here.
  const quiet = !!data && data.orders.active === 0 && data.orders.deliveredToday === 0;
  const clients = useClients({ enabled: quiet });
  // [Inc 2] Open customer problems (S15). b1208: every kind, always asked (U-20).
  const cases = useQuery<Page<CaseDto>, ApiError>({ queryKey: qk.cases.mine, queryFn: fetchMyCases });
  // [Inc 2] What the vans are bringing back (S13), polled every 15 s while Home is focused.
  const scanFlowOn = config.features.scanFlow;
  const incomingPoll = useFocusedInterval(POLL_MS.storeIncoming, scanFlowOn);
  const incoming = useQuery<StoreIncomingDto, ApiError>({
    queryKey: qk.store.incoming,
    queryFn: fetchStoreIncoming,
    enabled: scanFlowOn,
    refetchInterval: incomingPoll,
  });
  // [Inc 3] The day that waits for the shop: sent back or reopened, or an earlier day never sent (ux-01).
  const dayEndOn = config.features.dayEnd;
  const dayEnd = useDayEndDue(Date.now());
  // [launch] The drivers with the shop's work (S23; one key with S23), asked on every visit and pull. It polls every
  // 30 s while Home is in front, and only while something is under way: an active order (a driver is listed from its
  // assignment), a van coming back (a refill on the road has the shop's cylinders on it) or a driver in the last answer.
  const vansComing = scanFlowOn ? incoming.data?.vans.length ?? 0 : 0;
  const driversPoll = useFocusedInterval(POLL_MS.ordersList);
  const drivers = useQuery<DistributorDriversDto, ApiError>({
    queryKey: shopKeys.drivers,
    queryFn: fetchShopDrivers,
    refetchInterval: (query) =>
      activeCount > 0 || vansComing > 0 || (query.state.data?.drivers.length ?? 0) > 0 ? driversPoll : false,
  });

  const refetchHome = home.refetch;
  const refetchActive = active.refetch;
  const refetchClients = clients.refetch;
  const refetchCases = cases.refetch;
  const refetchIncoming = incoming.refetch;
  const refetchDayEnd = dayEnd.refetch;
  const refetchDrivers = drivers.refetch;
  const refetchAll = useCallback(
    () =>
      Promise.all([
        refetchHome(),
        activeCount > 0 ? refetchActive() : undefined,
        quiet ? refetchClients() : undefined,
        refetchCases(),
        refetchDrivers(),
        scanFlowOn ? refetchIncoming() : undefined,
        dayEndOn ? refetchDayEnd() : undefined,
      ]),
    [
      refetchHome,
      refetchActive,
      refetchClients,
      refetchCases,
      refetchDrivers,
      refetchIncoming,
      refetchDayEnd,
      activeCount,
      quiet,
      scanFlowOn,
      dayEndOn,
    ],
  );
  const pull = usePullRefresh(refetchAll);
  useRefetchOnReturn(refetchAll);

  // The header says hello once the shop's name is known; "Smart Fleet" until then, or if it fails.
  const businessName = data?.distributor.businessName;
  useEffect(() => {
    navigation.setOptions({ title: businessName ? t('home.greeting', { name: businessName }) : t('common.appName') });
  }, [navigation, businessName, t]);

  const openCases = cases.data?.items ?? [];
  // [launch] Only while a driver is listed (saved data counts); a failed /distributor/drivers with nothing saved,
  // or an older server without the route, hides the row.
  const driversLine = homeDriversLine(t, drivers.data?.drivers ?? []);
  // A failed /store/incoming with nothing saved hides its row; the wallet card's strip says the rest.
  const vans = scanFlowOn ? incoming.data?.vans : undefined;
  const coming = vans ? cylindersComing(vans) : 0;
  const openReceive = () => {
    // With exactly one van, the list is skipped and the scan opens (S13).
    if (vans && vans.length === 1) navigation.navigate('ReceiveScan', { vehicleId: vans[0].vehicle.id });
    else navigation.navigate('ReceiveList');
  };
  const storeSet = data?.distributor.storeSet ?? true;
  const accountActive = data ? data.distributor.status === 'ACTIVE' : true;
  const blocked = !storeSet || !accountActive;
  const showGetStarted = quiet && clients.data?.length === 0;

  const footer = blocked ? (
    <>
      <Text align="center">{!accountActive ? t('home.notActive') : t('home.noStore')}</Text>
      {office.phone ? (
        <Button label={t('common.actions.callOffice')} onPress={office.call} size="lg" icon="call" />
      ) : (
        <Button label={t('home.newOrder')} onPress={() => undefined} size="lg" icon="order" disabled />
      )}
    </>
  ) : (
    <Button label={t('home.newOrder')} onPress={() => navigation.navigate('NewOrder')} size="lg" icon="order" />
  );

  return (
    <Screen refreshing={pull.refreshing} onRefresh={pull.onRefresh} footer={footer}>
      <View style={styles.stack}>
        <WalletCard
          wallet={data?.wallet}
          loading={home.isPending}
          failed={home.isError && !data}
          savedAt={home.isError && data ? home.dataUpdatedAt : null}
          onRetry={() => void home.refetch()}
          onAddMoney={() => navigation.navigate('TopupAmount')}
          onBeingChecked={(one) =>
            one ? navigation.navigate('TopupStatus', { id: one.id }) : navigation.navigate('Wallet', { filter: 'topups' })
          }
          onNeedsScreenshot={(payment) => navigation.navigate('TopupStatus', { id: payment.id })}
        />

        {showGetStarted && data ? (
          <GetStarted
            moneyIn={isPositivePaisa(data.wallet.balancePaisa) || isPositivePaisa(data.wallet.pendingTopupPaisa)}
            onAddMoney={() => navigation.navigate('TopupAmount')}
            onAddCustomer={() => navigation.navigate('AddCustomer')}
            onNewOrder={() => navigation.navigate('NewOrder')}
          />
        ) : null}

        {openCases.length > 0 ? (
          <StatusRow
            tone="danger"
            icon="error"
            title={t('home.problems', { count: openCases.length })}
            subtitle={t('home.problemsHelp')}
            onPress={() =>
              openCases.length === 1
                ? navigation.navigate('OrderDetail', { orderId: openCases[0].order.id })
                : navigation.navigate('Cases')
            }
          />
        ) : null}
        {driversLine ? (
          <StatusRow
            icon="truck"
            title={t('home.drivers.title')}
            subtitle={driversLine}
            subtitleStrong
            onPress={() => navigation.navigate('Drivers')}
            testID="home.drivers"
          />
        ) : null}
        {vans ? (
          <StatusRow
            icon="store"
            title={t('home.tiles.receive')}
            subtitle={coming > 0 ? t('home.tiles.receiveComing', { count: coming }) : t('home.tiles.receiveNone')}
            subtitleStrong={coming > 0}
            onPress={openReceive}
            testID="home.receive"
          />
        ) : null}
        {dayEndOn ? (
          <StatusRow
            icon="sheet"
            tone={dayEnd.target.due === 'SENT_BACK' ? 'danger' : 'default'}
            title={t('home.tiles.dayEnd')}
            subtitle={dayEndLine(dayEnd.target, t)}
            subtitleStrong={dayEnd.target.due === 'READY' || dayEnd.target.due === 'NOT_SENT'}
            onPress={() => navigation.navigate('DayEnd', { date: dayEnd.target.date })}
            testID="home.dayEnd"
          />
        ) : null}

        <TileGrid>
          {[
            <HomeTile
              key="orders"
              icon="order"
              label={t('home.tiles.orders')}
              badge={activeCount > 0 ? String(activeCount) : undefined}
              accessibilityLabel={activeCount > 0 ? t('home.tiles.ordersA11y', { count: activeCount }) : undefined}
              onPress={() => navigation.navigate('Orders')}
            />,
            <HomeTile
              key="customers"
              icon="customers"
              label={t('home.tiles.customers')}
              onPress={() => navigation.navigate('Customers')}
            />,
            <HomeTile
              key="history"
              icon="wallet"
              label={t('home.tiles.history')}
              onPress={() => navigation.navigate('Wallet')}
            />,
            ...(config.features.refills
              ? [
                  <HomeTile
                    key="refills"
                    icon="fuel"
                    label={t('home.tiles.refills')}
                    onPress={() => navigation.navigate('Refills')}
                  />,
                ]
              : []),
            <HomeTile
              key="cylinders"
              icon="cylinder"
              label={t('home.tiles.cylinders')}
              onPress={() => navigation.navigate('Cylinders')}
            />,
          ]}
        </TileGrid>

        {activeCount > 0 && !(active.isError && !active.data) ? (
          <ActiveOrders
            orders={active.data?.pages.flatMap((page) => page.items)}
            total={active.data && !active.hasNextPage ? active.data.pages.flatMap((page) => page.items).length : activeCount}
            onOpen={(order) => navigation.navigate('OrderDetail', { orderId: order.id })}
            onMore={() => navigation.navigate('Orders', { tab: 'active' })}
          />
        ) : null}
      </View>
    </Screen>
  );
}

interface WalletCardProps {
  wallet: WalletSummary | undefined;
  loading: boolean;
  failed: boolean;
  /** Set when the balance shown is saved data whose refresh failed. */
  savedAt: number | null;
  onRetry: () => void;
  onAddMoney: () => void;
  /** Opens the one top-up being checked, or History on "Top-ups" when there are several. */
  onBeingChecked: (one: PaymentDto | null) => void;
  /** b1208: opens the top-up that waits for its screenshot. */
  onNeedsScreenshot: (payment: PaymentDto) => void;
}

/** The wallet card (agreed sample screen 1): brand background, white text, never "Rs 0" while loading. */
function WalletCard({ wallet, loading, failed, savedAt, onRetry, onAddMoney, onBeingChecked, onNeedsScreenshot }: WalletCardProps) {
  const { t } = useTranslation();
  const bannerShowing = useNoConnection();
  const pendingCount = wallet?.pendingTopupCount ?? 0;
  const showPending = !!wallet && isPositivePaisa(wallet.pendingTopupPaisa);
  // The shop's top-up list, whenever one is being checked: one being checked opens itself, and (b1208)
  // one that waits for its screenshot turns the row into "Screenshot needed".
  const mine = useQuery<PaymentDto[], ApiError>({
    queryKey: qk.topups.mine,
    queryFn: fetchMyTopups,
    enabled: showPending,
  });
  const onePending = pendingCount === 1 ? mine.data?.find((p) => p.stage === 'BEING_CHECKED') ?? null : null;
  const needsShot = showPending ? oldestNeedingScreenshot(mine.data) : null;
  // Nothing saved and no connection: the card says so at once, not after the retries (which go on).
  const unavailable = failed || (!wallet && loading && bannerShowing);

  return (
    <Card tone="brand" rounded="lg" padding={space.lg}>
      <Text variant="label" tone="onBrandMuted">
        {t('wallet.card.balance')}
      </Text>
      {wallet ? (
        <View style={styles.balanceRow}>
          <MoneyText paisa={wallet.balancePaisa} variant="display" tone="onBrand" numberOfLines={1} testID="home-balance" />
          {wallet.lowBalance ? <StatusChip tone="warning" icon="warn" label={t('home.lowBalance')} /> : null}
        </View>
      ) : loading && !unavailable ? (
        <View style={styles.skeletons} accessibilityLabel={t('common.loading')}>
          <Skeleton width="55%" height={40} />
          <Skeleton width="35%" height={16} />
        </View>
      ) : null}

      {unavailable ? (
        <View style={styles.cardError} accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text tone="onBrand">{t('wallet.card.loadError')}</Text>
          {/* While the "No connection" banner shows, its Try again is the only one. */}
          {bannerShowing ? null : (
            <Button label={t('common.actions.tryAgain')} onPress={onRetry} variant="inverse" fullWidth={false} />
          )}
        </View>
      ) : null}

      {wallet && savedAt !== null ? (
        <View style={styles.saved}>
          <Icon name="history" size={20} tone="onBrandMuted" />
          <Text variant="caption" tone="onBrandMuted" style={styles.flex}>
            {t('common.stale', { time: savedAtText(savedAt) })}
          </Text>
          {/* While the "No connection" banner shows, its Try again is the only one. */}
          {!bannerShowing ? <OnBrandLink label={t('common.actions.tryAgain')} onPress={onRetry} /> : null}
        </View>
      ) : null}

      {needsShot ? (
        <Pressable
          onPress={() => onNeedsScreenshot(needsShot)}
          accessibilityRole="button"
          accessibilityHint={t('wallet.card.needsScreenshotHint')}
          android_ripple={{ color: colors.rippleOnBrand }}
          style={styles.pendingRow}
          testID="home.needsScreenshot"
        >
          <Icon name="photo" size={20} tone="onBrand" />
          <Text tone="onBrand" style={styles.flex}>
            {t('topup.status.needsScreenshot')}
          </Text>
          <MoneyText paisa={needsShot.amountPaisa} variant="bodyStrong" tone="onBrand" />
          <Icon name="chevron" size={20} tone="onBrand" />
        </Pressable>
      ) : showPending ? (
        <Pressable
          onPress={() => onBeingChecked(onePending)}
          accessibilityRole="button"
          accessibilityHint={t('wallet.card.beingCheckedHint')}
          android_ripple={{ color: colors.rippleOnBrand }}
          style={styles.pendingRow}
        >
          <Icon name="checking" size={20} tone="onBrand" />
          <Text tone="onBrand" style={styles.flex}>
            {t('wallet.card.beingChecked')}
          </Text>
          <MoneyText paisa={wallet.pendingTopupPaisa} variant="bodyStrong" tone="onBrand" />
          <Icon name="chevron" size={20} tone="onBrand" />
        </Pressable>
      ) : null}

      {wallet ? (
        <Button
          label={t('wallet.card.addMoney')}
          onPress={onAddMoney}
          variant="inverse"
          icon="addMoney"
          style={styles.addMoney}
        />
      ) : null}
    </Card>
  );
}

/** A text button in white on the wallet card ("Try again" after "Saved 11:08 am"), 48 dp tall. */
function OnBrandLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={sizes.hitSlop}
      android_ripple={{ color: colors.rippleOnBrand }}
      style={styles.onBrandLink}
    >
      <Text variant="label" tone="onBrand">
        {label}
      </Text>
    </Pressable>
  );
}

/** A new shop's first three steps (shop spec §D item 3). "Add money" gets a tick once money is in. */
function GetStarted({
  moneyIn,
  onAddMoney,
  onAddCustomer,
  onNewOrder,
}: {
  moneyIn: boolean;
  onAddMoney: () => void;
  onAddCustomer: () => void;
  onNewOrder: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card padding={0}>
      <Text variant="heading" style={styles.cardTitle}>
        {t('home.getStarted.title')}
      </Text>
      <ListRow
        leadingIcon="addMoney"
        title={t('home.getStarted.addMoney')}
        onPress={onAddMoney}
        chevron={!moneyIn}
        trailing={moneyIn ? <Icon name="ok" size={24} tone="success" label={t('home.getStarted.done')} /> : undefined}
      />
      <Divider />
      <ListRow leadingIcon="customer" title={t('home.getStarted.addCustomer')} onPress={onAddCustomer} chevron />
      <Divider />
      <ListRow leadingIcon="order" title={t('home.getStarted.newOrder')} onPress={onNewOrder} chevron />
    </Card>
  );
}

/**
 * A status row above the tiles (Inc 2/3 spec §2.1; the `HubTile` row): an icon in its circle, a bold
 * title, one grey line and a chevron. The customer problems row is red (`danger`, the `error` icon);
 * Receive and Day-end use the default card, with Receive's live count in bold brand text. [launch] Your
 * drivers (the `truck` icon) names the drivers in bold brand text.
 */
function StatusRow({
  icon,
  title,
  subtitle,
  subtitleStrong = false,
  tone = 'default',
  onPress,
  testID,
}: {
  icon: IconName;
  title: string;
  subtitle: string;
  /** The grey line carries a live count: bold brand text ("3 coming back"). */
  subtitleStrong?: boolean;
  tone?: 'default' | 'danger';
  onPress: () => void;
  testID?: string;
}) {
  const danger = tone === 'danger';
  return (
    <Card onPress={onPress} tone={tone} accessibilityLabel={`${title}, ${subtitle}`} testID={testID}>
      <View style={styles.statusRow}>
        <View style={[styles.statusIcon, danger ? null : styles.statusIconDefault]}>
          <Icon name={icon} size={24} tone={danger ? 'danger' : 'brand'} />
        </View>
        <View style={styles.flex}>
          <Text variant="heading">{title}</Text>
          <Text variant={subtitleStrong ? 'bodyStrong' : 'body'} tone={subtitleStrong ? 'brand' : 'secondary'}>
            {subtitle}
          </Text>
        </View>
        <Icon name="chevron" size={24} tone="secondary" />
      </View>
    </Card>
  );
}

/**
 * The Day-end row's grey line (review23 ux-01): a day that waits for the shop by its date ("Sat 24 Oct
 * sent back · fix it", "Sat 24 Oct not sent yet"); otherwise today's state in the chip's words ("Waiting
 * for office", "Approved · day closed"), or "Send today's count" before anything is sent.
 */
function dayEndLine(target: DayEndTarget, t: TFunction): string {
  if (target.due) return t(`home.tiles.dayEndDue.${target.due}`, { date: formatIsoDay(target.date) });
  if (target.stage === 'NOT_STARTED' || target.stage === 'SENT_BACK') return t('home.tiles.dayEndHelp');
  return t(`stages.dayEnd.${target.stage}`);
}

/** Two tiles a row; an odd last tile keeps half the width. */
function TileGrid({ children }: { children: ReactNode[] }) {
  const rows: ReactNode[][] = [];
  for (let i = 0; i < children.length; i += 2) rows.push(children.slice(i, i + 2));
  return (
    <View style={styles.grid}>
      {rows.map((pair, index) => (
        <View key={index} style={styles.gridRow}>
          {pair}
          {pair.length === 1 ? <View style={styles.flex} /> : null}
        </View>
      ))}
    </View>
  );
}

/** A Home tile (shop spec §D item 5): an icon in its circle and one or two words, at least 96 dp tall. */
function HomeTile({
  icon,
  label,
  badge,
  accessibilityLabel,
  onPress,
}: {
  icon: IconName;
  label: string;
  /** A count in the top end corner (My orders' active orders). */
  badge?: string;
  accessibilityLabel?: string;
  onPress: () => void;
}) {
  return (
    <Card onPress={onPress} style={styles.tile} accessibilityLabel={accessibilityLabel ?? label}>
      <View style={styles.tileIcon}>
        <Icon name={icon} size={32} tone="brand" />
      </View>
      <Text variant="heading" align="center" numberOfLines={2}>
        {label}
      </Text>
      {badge ? (
        <View style={styles.badge} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <StatusChip tone="brand" label={badge} />
        </View>
      ) : null}
    </Card>
  );
}

/** "Active orders": up to three rows, newest first, and "+n more" (shop spec §D item 6). */
function ActiveOrders({
  orders,
  total,
  onOpen,
  onMore,
}: {
  /** The active list's rows, or undefined while it loads. */
  orders: OrderDto[] | undefined;
  total: number;
  onOpen: (order: OrderDto) => void;
  onMore: () => void;
}) {
  const { t } = useTranslation();
  const shown = orders?.slice(0, ACTIVE_ROWS) ?? [];
  const more = Math.max(0, total - shown.length);
  return (
    <View style={styles.section}>
      <Text variant="label" tone="secondary" accessibilityRole="header">
        {t('home.activeTitle')}
      </Text>
      {orders === undefined ? (
        <SkeletonList rows={2} />
      ) : shown.length > 0 ? (
        <Card padding={0}>
          {shown.map((order, index) => (
            <View key={order.id}>
              {index > 0 ? <Divider /> : null}
              <OrderRow order={order} onPress={() => onOpen(order)} />
            </View>
          ))}
          {more > 0 ? (
            <>
              <Divider />
              <Pressable
                onPress={onMore}
                accessibilityRole="button"
                android_ripple={{ color: colors.ripple }}
                style={styles.moreRow}
              >
                <Text variant="bodyStrong" tone="brand" style={styles.flex}>
                  {t('home.moreOrders', { count: more })}
                </Text>
                <Icon name="chevron" size={24} tone="brand" />
              </Pressable>
            </>
          ) : null}
        </Card>
      ) : null}
    </View>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
  flex: { flex: 1 },
  balanceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.md, rowGap: space.xs },
  skeletons: { gap: space.sm, paddingVertical: space.xs },
  cardError: { gap: space.md, paddingVertical: space.sm, alignItems: 'flex-start' },
  saved: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: space.xs },
  onBrandLink: {
    minHeight: sizes.touch,
    justifyContent: 'center',
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
  },
  // No tint behind it: white text stays on the full wallet colour (6.75:1).
  pendingRow: {
    minHeight: sizes.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginTop: space.md,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.onBrandSubtle,
    overflow: 'hidden',
  },
  addMoney: { marginTop: space.lg },
  cardTitle: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.xs },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  statusIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // On the white card the circle is the tiles' brandSoft one.
  statusIconDefault: { backgroundColor: colors.brandSoft },
  grid: { gap: space.md },
  gridRow: { flexDirection: 'row', gap: space.md },
  tile: { flex: 1, minHeight: 96, alignItems: 'center', justifyContent: 'center', gap: space.sm },
  tileIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: { position: 'absolute', top: space.sm, end: space.sm },
  section: { gap: space.sm },
  moreRow: {
    minHeight: sizes.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    backgroundColor: colors.surface,
  },
  divider: { height: 1, backgroundColor: colors.border },
});
