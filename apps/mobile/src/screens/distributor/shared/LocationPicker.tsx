import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import MapView, { MAPS_ENABLED, Marker, type MapPressEvent, type MarkerDragStartEndEvent } from '../../../components/AppMap';
import * as Location from 'expo-location';
import { useAppConfig } from '../../../hooks/useAppConfig';
import { Button, colors, Field, Icon, layout, radius, sizes, space, Text } from '../../../ui';
import { CostLine, roundPin, type CostPanelState, type Pin } from './CostPanel';
import { PLACE_SEARCH_MIN_LENGTH, searchPlaces, type PlaceResult } from './places';

/** Where the map opens when the shop's store isn't known yet: central Lahore. */
const FALLBACK_CENTER: Pin = { lat: 31.5204, lng: 74.3587 };
const MAP_HEIGHT = 240;
const LOCATION_TIMEOUT_MS = 15_000;
/** How far the map zooms in on a pin. */
const PIN_DELTA = 0.005;
const AREA_DELTA = 0.05;

type LocateState = 'idle' | 'locating' | 'denied' | 'failed';

export interface LocationPickerProps {
  pin: Pin | null;
  onPinChange: (pin: Pin) => void;
  /** The shop's store, so the map opens where the shop is. */
  center?: Pin | null;
  costState: CostPanelState;
}

/**
 * The delivery spot (shop spec §M items 3–5; Add customer step 2 and New address): a search box, the
 * map with "Use my location" over its bottom-end corner (the location permission is asked on that
 * tap only), a pin to drop and drag, and one line under the map with the result. Typed fields (House
 * and street) sit on the form, not here.
 *
 * The place search runs only when the user taps Search (or the keyboard's search key), never while
 * typing: the OSM Nominatim policy forbids searching as you type (places.ts). The office can switch it
 * off without an app update (`places.search.enabled`, `features.placeSearch`): the search box goes.
 */
export function LocationPicker({ pin, onPinChange, center, costState }: LocationPickerProps) {
  const { t } = useTranslation();
  const { config } = useAppConfig();
  const searchOn = config.features.placeSearch;
  const mapRef = useRef<MapView>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceResult[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'searching' | 'done' | 'failed'>('idle');
  /** Counts searches, so only the newest answer is shown, and none after the text changed or the screen closed. */
  const searchSeq = useRef(0);
  const [locate, setLocate] = useState<LocateState>('idle');
  const start = pin ?? center ?? FALLBACK_CENTER;
  const [initialRegion] = useState(() => ({
    latitude: start.lat,
    longitude: start.lng,
    latitudeDelta: pin ? PIN_DELTA : AREA_DELTA,
    longitudeDelta: pin ? PIN_DELTA : AREA_DELTA,
  }));

  // The shop's store can arrive after the map opened: go there while no pin is dropped yet.
  const centerLat = center?.lat;
  const centerLng = center?.lng;
  const hasPin = pin !== null;
  useEffect(() => {
    if (hasPin || centerLat === undefined || centerLng === undefined) return;
    mapRef.current?.animateToRegion(
      { latitude: centerLat, longitude: centerLng, latitudeDelta: AREA_DELTA, longitudeDelta: AREA_DELTA },
      400,
    );
  }, [centerLat, centerLng, hasPin]);

  // A pin on the map answers a "Use my location" that didn't work.
  useEffect(() => {
    if (hasPin) setLocate((current) => (current === 'denied' || current === 'failed' ? 'idle' : current));
  }, [hasPin, pin?.lat, pin?.lng]);

  useEffect(
    () => () => {
      searchSeq.current += 1;
    },
    [],
  );

  const canSearch = query.trim().length >= PLACE_SEARCH_MIN_LENGTH;

  // Searches on a tap only (never while typing); one at a time, and searchPlaces keeps them a second apart.
  const runSearch = () => {
    const text = query.trim();
    if (text.length < PLACE_SEARCH_MIN_LENGTH || searchState === 'searching') return;
    const seq = ++searchSeq.current;
    setSearchState('searching');
    searchPlaces(text)
      .then((found) => {
        if (seq !== searchSeq.current) return;
        setResults(found);
        setSearchState('done');
      })
      .catch(() => {
        if (seq !== searchSeq.current) return;
        setResults([]);
        setSearchState('failed');
      });
  };

  // New text makes the last answer stale: it goes, and a search still running is not shown.
  const changeQuery = (text: string) => {
    setQuery(text);
    if (searchState === 'idle') return;
    searchSeq.current += 1;
    setResults([]);
    setSearchState('idle');
  };

  const moveTo = (next: Pin) => {
    const rounded = roundPin(next);
    onPinChange(rounded);
    mapRef.current?.animateToRegion(
      { latitude: rounded.lat, longitude: rounded.lng, latitudeDelta: PIN_DELTA, longitudeDelta: PIN_DELTA },
      400,
    );
  };

  const pickPlace = (place: PlaceResult) => {
    searchSeq.current += 1;
    setQuery('');
    setResults([]);
    setSearchState('idle');
    moveTo({ lat: place.lat, lng: place.lng });
  };

  const locateMe = async () => {
    setLocate('locating');
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        setLocate('denied');
        return;
      }
      const position = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), LOCATION_TIMEOUT_MS)),
      ]);
      if (!position) {
        setLocate('failed');
        return;
      }
      moveTo({ lat: position.coords.latitude, lng: position.coords.longitude });
      setLocate('idle');
    } catch {
      setLocate('failed');
    }
  };

  // The line names only the ways this app has: the search and the map can each be missing.
  const locateError =
    locate === 'denied'
      ? t(
          searchOn
            ? 'customers.location.locationDenied'
            : MAPS_ENABLED
              ? 'customers.location.locationDeniedNoSearch'
              : 'customers.location.locationDeniedNoSearchNoMap',
        )
      : locate === 'failed'
        ? t(
            searchOn
              ? MAPS_ENABLED
                ? 'customers.location.locationFailed'
                : 'customers.location.locationFailedNoMap'
              : MAPS_ENABLED
                ? 'customers.location.locationFailedNoSearch'
                : 'customers.location.locationFailedNoSearchNoMap',
          )
        : null;

  return (
    <View style={styles.wrap}>
      {searchOn ? (
        <>
          <Field
            leadingIcon="search"
            value={query}
            onChangeText={changeQuery}
            placeholder={t('customers.location.searchPlaceholder')}
            autoCapitalize="words"
            returnKeyType="search"
            onSubmitEditing={runSearch}
            rightAction={canSearch ? { label: t('customers.location.searchAction'), onPress: runSearch } : undefined}
            helper={searchState === 'searching' ? t('customers.location.searching') : undefined}
          />
          {searchState === 'done' && results.length === 0 ? (
            <Text tone="secondary">{t(MAPS_ENABLED ? 'customers.location.noResults' : 'customers.location.noResultsNoMap')}</Text>
          ) : null}
          {searchState === 'failed' ? (
            <Text tone="danger">{t(MAPS_ENABLED ? 'customers.location.searchFailed' : 'customers.location.searchFailedNoMap')}</Text>
          ) : null}
          {results.length > 0 ? (
            <View style={styles.resultsBlock}>
              <View style={styles.results}>
                {results.map((place, index) => (
                  <Pressable
                    key={place.key}
                    onPress={() => pickPlace(place)}
                    accessibilityRole="button"
                    accessibilityLabel={place.name}
                    android_ripple={{ color: colors.ripple }}
                    style={[styles.result, index > 0 ? styles.resultDivider : null]}
                  >
                    <Icon name="map" size={20} tone="secondary" />
                    <Text numberOfLines={2} style={styles.flex}>
                      {place.name}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {/* [launch] The places come from OpenStreetMap: Nominatim's usage policy asks for this credit. */}
              <Text variant="caption" tone="secondary">
                {t('customers.location.osmCredit')}
              </Text>
            </View>
          ) : null}
        </>
      ) : null}

      <View style={styles.map}>
        <View style={StyleSheet.absoluteFill} accessible accessibilityLabel={t('customers.location.mapA11y')}>
          <MapView
            ref={mapRef}
            style={StyleSheet.absoluteFill}
            initialRegion={initialRegion}
            toolbarEnabled={false}
            zoomControlEnabled={false}
            onPress={(event: MapPressEvent) => {
              const { latitude, longitude } = event.nativeEvent.coordinate;
              onPinChange(roundPin({ lat: latitude, lng: longitude }));
            }}
          >
            {pin ? (
              <Marker
                coordinate={{ latitude: pin.lat, longitude: pin.lng }}
                title={t('customers.location.pin')}
                pinColor={colors.brand}
                draggable
                onDragEnd={(event: MarkerDragStartEndEvent) => {
                  const { latitude, longitude } = event.nativeEvent.coordinate;
                  onPinChange(roundPin({ lat: latitude, lng: longitude }));
                }}
              />
            ) : null}
          </MapView>
        </View>
        <View style={styles.locate} pointerEvents="box-none">
          <Button
            label={t('customers.location.useMyLocation')}
            onPress={() => void locateMe()}
            icon="navigate"
            variant="secondary"
            fullWidth={false}
            loading={locate === 'locating'}
            loadingLabel={t('customers.location.locating')}
            style={styles.locateButton}
          />
        </View>
      </View>

      <CostLine state={costState} locateError={locateError} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.md },
  // The place list and, right under it, the OpenStreetMap credit.
  resultsBlock: { gap: space.xs },
  results: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  result: {
    minHeight: sizes.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  resultDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  flex: { flex: 1 },
  map: {
    height: MAP_HEIGHT,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.sunken,
  },
  // "Use my location" over the map's bottom-end corner, 8 dp in.
  locate: { position: 'absolute', bottom: space.sm, end: space.sm, start: space.sm },
  // A hugging Button aligns itself to the start; this one belongs at the end.
  locateButton: { alignSelf: 'flex-end' },
});
