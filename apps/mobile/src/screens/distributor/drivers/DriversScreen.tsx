import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { DistributorDriverDto, DistributorDriversDto } from '@smartfleet/shared-types';
import type { ApiError } from '../../../api/errors';
import { POLL_MS } from '../../../api/keys';
import MapView, { MAPS_ENABLED, Marker } from '../../../components/AppMap';
import { useFocusedInterval } from '../../../hooks/useFocusedInterval';
import { useNow } from '../../../hooks/useNow';
import {
  Button,
  colors,
  EmptyState,
  FirstLoadState,
  layout,
  ListRow,
  radius,
  Screen,
  Skeleton,
  SkeletonList,
  sizes,
  space,
  Text,
  useNoConnection,
  useReduceMotion,
} from '../../../ui';
import { fetchShopDrivers } from '../shared/api';
import { CallButton, RowIconButton } from '../shared/CallButton';
import { shopKeys } from '../shared/keys';
import { useShopNavigation } from '../shared/navigation';
import { usePullRefresh, useRefetchOnReturn } from '../shared/refresh';
import { StaleNotice } from '../shared/StaleNotice';
import {
  cameraKey,
  cameraTarget,
  dotOf,
  fitAll,
  freshnessText,
  jobRows,
  mapPins,
  rowLabel,
  settleMode,
  type CameraMode,
  type JobRow,
} from './driversModel';

/** The map's height: the delivery-spot picker's, so about two drivers stay in view under it at 360 × 640 dp. */
const MAP_HEIGHT = 240;
/** How often "Updated 2 min ago" ages, and an old dot hides, between polls and offline. */
const CLOCK_MS = 15_000;
/** The camera's move to a new fit or to one driver; none under reduce-motion. */
const CAMERA_MS = 500;

/**
 * [launch] S23 Your drivers (UX_MOBILE §7.3; API_CONTRACT §7.3 `GET /distributor/drivers`), opened from Home's row:
 * the drivers with the shop's work now. Drivers belong to no shop, so the server lists a driver only while they have
 * this shop's orders (from the office's assignment until delivered, not delivered or cancelled; since 2026-12-12,
 * before only from "Done loading") or refills (from "Leave store" until the store receives one back), with only this
 * shop's rows, and sends their position only while it is fresh, not from before that work began, and while they do
 * no other shop's work (nor did in the last 2 minutes). One current point per driver, never a history; the answer
 * stays in memory only (the server sends it `no-store`, so the phone's HTTP cache doesn't write it to disk), and
 * nothing hands it to another app.
 *
 * With the Maps key a 240 dp map sits fixed above the list (never inside it, so its drags never fight scrolling or
 * pull-to-refresh): a blue pin per driver whose location shows and the orange store pin, fitted to them until the
 * person moves the map; "Show all" brings the fit back and a driver's map button follows him. Without the key
 * (SF_NO_MAP=1) the list alone, and no map code runs. Each driver: his name, how fresh his location is ("Updated 2
 * min ago", "No location right now"), his map and call buttons, then a row per order or refill that opens it, with
 * "About 2 km from Sana" under it while his location shows. Asks every 20 s while in front; a clock ages the words
 * and hides a dot past 3 minutes between polls and offline. No footer: the screen only shows (as S15).
 */
export function DriversScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const bannerShowing = useNoConnection();
  const poll = useFocusedInterval(POLL_MS.orderOnTheWay);
  const drivers = useQuery<DistributorDriversDto, ApiError>({
    queryKey: shopKeys.drivers,
    queryFn: fetchShopDrivers,
    refetchInterval: poll,
    // Opened to see where the drivers are now: always ask on open, even when Home's answer (the same key) is under
    // 30 s old, instead of showing it until the first poll 20 s later.
    refetchOnMount: 'always',
  });
  const pull = usePullRefresh(drivers.refetch);
  useRefetchOnReturn(drivers.refetch);
  const now = useNow(CLOCK_MS);
  const view = drivers.data;
  const fetchedAt = drivers.dataUpdatedAt;
  const listed = view?.drivers ?? [];

  // Where the map looks: the fit (the default), one driver, or wherever the person moved it. Following a driver
  // who lost his dot or left, or any mode once nobody is listed, goes back to the fit.
  const [chosen, setChosen] = useState<CameraMode>('all');
  const mode = settleMode(chosen, view, fetchedAt, now);
  useEffect(() => {
    if (mode !== chosen) setChosen(mode);
  }, [mode, chosen]);

  const open = (row: JobRow) => {
    if (row.kind === 'order') navigation.navigate('OrderDetail', { orderId: row.id });
    else navigation.navigate('RefillDetail', { refillId: row.id });
  };

  return (
    <Screen scroll={false} padded={false}>
      {MAPS_ENABLED && view && listed.length > 0 ? (
        <DriversMap view={view} fetchedAt={fetchedAt} now={now} mode={mode} onModeChange={setChosen} />
      ) : null}
      {MAPS_ENABLED && !view && !drivers.isError && !bannerShowing ? <MapSkeleton /> : null}
      <FlatList
        style={styles.list}
        data={listed}
        keyExtractor={(driver) => driver.id}
        // The rows age with the clock and with each answer's time, even when the answer itself is unchanged.
        extraData={`${now}|${fetchedAt}`}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          drivers.isError && view ? (
            <View style={styles.header}>
              <StaleNotice updatedAt={drivers.dataUpdatedAt} onRetry={() => void drivers.refetch()} />
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <DriverBlock
            driver={item}
            fetchedAt={fetchedAt}
            now={now}
            onShowOnMap={() => setChosen({ driverId: item.id })}
            onOpen={open}
          />
        )}
        ItemSeparatorComponent={Divider}
        ListEmptyComponent={
          <View style={styles.empty}>
            {!view ? (
              <FirstLoadState
                error={drivers.error}
                isError={drivers.isError}
                skeleton={<SkeletonList rows={2} />}
                onRetry={() => void drivers.refetch()}
              />
            ) : (
              <EmptyState icon="truck" title={t('home.drivers.empty')} />
            )}
          </View>
        }
        refreshControl={
          <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} colors={[colors.brand]} tintColor={colors.brand} />
        }
      />
    </Screen>
  );
}

/**
 * One driver: a header with their name and how fresh their location is (one element for screen readers: "Kashif,
 * Updated 1 min ago"), their map button (map build, while their dot shows) and call button; then a row per order of
 * this shop they have (from the assignment) or refill on their van, each opening it. The header itself isn't
 * pressable, so no row is a dead tap.
 */
function DriverBlock({
  driver,
  fetchedAt,
  now,
  onShowOnMap,
  onOpen,
}: {
  driver: DistributorDriverDto;
  fetchedAt: number;
  now: number;
  onShowOnMap: () => void;
  onOpen: (row: JobRow) => void;
}) {
  const { t } = useTranslation();
  const located = dotOf(driver, fetchedAt, now) !== null;
  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <View style={styles.who} accessible accessibilityLabel={rowLabel(t, driver, fetchedAt, now)}>
          <Text variant="bodyStrong">{driver.name}</Text>
          <Text variant="caption" tone="secondary">
            {freshnessText(t, driver, fetchedAt, now)}
          </Text>
        </View>
        {MAPS_ENABLED && located ? (
          <RowIconButton icon="map" label={t('home.drivers.showOnMap', { name: driver.name })} onPress={onShowOnMap} />
        ) : null}
        <CallButton phone={driver.phone} label={t('home.drivers.call', { name: driver.name })} />
      </View>
      {jobRows(t, driver, fetchedAt, now).map((row) => (
        <ListRow
          key={`${row.kind}:${row.id}`}
          title={row.title}
          subtitle={row.subtitle ?? undefined}
          onPress={() => onOpen(row)}
          chevron
          style={styles.job}
        />
      ))}
    </View>
  );
}

/**
 * The map, in an APK with the Maps key only (the screen renders it under `MAPS_ENABLED`, and only while someone is
 * listed). The camera fits the store and every dot, or follows one driver, and moves only when that target changed
 * (to about 11 m); once the person drags or zooms the map nothing moves by itself until "Show all". A pin tap opens
 * its callout and doesn't move the map; no Google Maps buttons, so the position never goes to another app. No zoom
 * buttons either: Google doesn't report their moves as the person's, so the camera would undo them, and "Show all"
 * sits in their corner; pinch and double-tap zoom, which do count as the person's. The camera is sent only once the
 * map is ready: before that the native map drops it.
 */
function DriversMap({
  view,
  fetchedAt,
  now,
  mode,
  onModeChange,
}: {
  view: DistributorDriversDto;
  fetchedAt: number;
  now: number;
  mode: CameraMode;
  onModeChange: (mode: CameraMode) => void;
}) {
  const { t } = useTranslation();
  const reduceMotion = useReduceMotion();
  const mapRef = useRef<MapView>(null);
  const target = cameraTarget(mode, view, fetchedAt, now);
  const key = cameraKey(mode, target);
  // The map opens on the fit: the mode is 'all' whenever the map appears.
  const [initialRegion] = useState(() => target ?? fitAll(view, fetchedAt, now));
  /** Where the camera was last sent; null once the person moved the map, so the next fit always moves it. */
  const aimed = useRef<string | null>(key);
  /** The native map drops a camera move until it is ready (it then shows `initialRegion`), so none is sent before. */
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!target || !key) {
      aimed.current = null;
      return;
    }
    // Not marked as sent: once the map is ready, a fit that changed meanwhile still moves it.
    if (!ready) return;
    if (key === aimed.current) return;
    aimed.current = key;
    mapRef.current?.animateToRegion(target, reduceMotion ? 0 : CAMERA_MS);
  }, [key, target, reduceMotion, ready]);

  return (
    <View style={styles.map}>
      <View style={StyleSheet.absoluteFill} accessible accessibilityLabel={t('home.drivers.mapA11y')}>
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          initialRegion={initialRegion}
          toolbarEnabled={false}
          zoomControlEnabled={false}
          moveOnMarkerPress={false}
          onMapReady={() => setReady(true)}
          onPanDrag={() => onModeChange('free')}
          onRegionChangeComplete={(_region, details) => {
            // Google Maps tells a drag or a pinch from the camera's own moves.
            if (details?.isGesture) onModeChange('free');
          }}
        >
          <Marker
            coordinate={{ latitude: view.store.lat, longitude: view.store.lng }}
            title={t('home.drivers.storePin')}
            pinColor={colors.warning}
          />
          {mapPins(t, view, fetchedAt, now).map((pin) => (
            <Marker
              key={pin.id}
              coordinate={{ latitude: pin.lat, longitude: pin.lng }}
              title={pin.name}
              description={pin.line}
              pinColor={colors.brand}
            />
          ))}
        </MapView>
      </View>
      {mode !== 'all' ? (
        // Outside the map's one accessible element, so screen readers reach it.
        <View style={styles.showAll} pointerEvents="box-none">
          <Button
            label={t('home.drivers.showAll')}
            onPress={() => onModeChange('all')}
            variant="secondary"
            fullWidth={false}
            style={styles.showAllButton}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The map's place while the first answer loads (map build only). */
function MapSkeleton() {
  return (
    <View style={styles.mapSkeleton}>
      <Skeleton height={MAP_HEIGHT} rounded={radius.lg} />
    </View>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  content: { paddingBottom: space.xxl, flexGrow: 1 },
  header: { padding: layout.gutter },
  empty: { padding: layout.gutter },
  map: {
    height: MAP_HEIGHT,
    marginHorizontal: layout.gutter,
    marginTop: layout.gutter,
    marginBottom: space.md,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.sunken,
  },
  mapSkeleton: { marginHorizontal: layout.gutter, marginTop: layout.gutter, marginBottom: space.md },
  // "Show all" over the map's bottom-end corner, 8 dp in (as "Use my location" on the delivery-spot picker).
  showAll: { position: 'absolute', bottom: space.sm, end: space.sm, start: space.sm },
  // A hugging Button aligns itself to the start; this one belongs at the end.
  showAllButton: { alignSelf: 'flex-end' },
  block: { backgroundColor: colors.surface },
  head: {
    minHeight: sizes.listRow,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  who: { flex: 1, gap: 2 },
  // His rows sit under his name, indented, so they read as his.
  job: { paddingStart: layout.gutter + space.xl },
  divider: { height: 1, backgroundColor: colors.border },
});
