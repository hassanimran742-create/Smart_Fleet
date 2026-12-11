import { forwardRef, useImperativeHandle, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useAppConfig } from '../hooks/useAppConfig';
import { colors, Icon, ltr, radius, space, Text } from '../ui';

/**
 * A stand-in for react-native-maps, for a build whose binary can't show the native map (an APK built
 * without the Google Maps key crashes on MapView). It has the same names (default `MapView`, `Marker`,
 * `animateToRegion`) and takes the props the screens pass, so AppMap.tsx hands it to the screens in
 * place of the real map when the build has no key. Only the delivery-spot picker shows it: the order's
 * tracking card and the drivers map ([launch] S23 Your drivers, which then shows its list alone) are hidden
 * without a map.
 */

export interface Region {
  latitude: number;
  longitude: number;
  latitudeDelta?: number;
  longitudeDelta?: number;
}

/** react-native-maps' `MapPressEvent` and `MarkerDragStartEndEvent`, as far as the screens read them. */
export interface MapCoordinateEvent {
  nativeEvent: { coordinate: { latitude: number; longitude: number } };
}

export interface MapViewProps {
  initialRegion?: Region;
  region?: Region;
  style?: StyleProp<ViewStyle>;
  /** Never called: the card has no map to tap. */
  onPress?: (event: MapCoordinateEvent) => void;
  /** Ignored (the real map's Google Maps buttons). */
  toolbarEnabled?: boolean;
  /** Ignored (the real map's zoom buttons). */
  zoomControlEnabled?: boolean;
  children?: ReactNode;
}

/** What a ref to the map offers: the same call as react-native-maps, doing nothing here. */
export interface MapViewHandle {
  animateToRegion: (region: Region, duration?: number) => void;
}

const MapView = forwardRef<MapViewHandle, MapViewProps>(function MapView({ style, children }, ref) {
  const { t } = useTranslation();
  // The card names the search only while the office has it on (`features.placeSearch`).
  const searchOn = useAppConfig().config.features.placeSearch;
  useImperativeHandle(ref, () => ({ animateToRegion: () => undefined }), []);
  return (
    <View style={[styles.card, style]}>
      <Icon name="map" size={32} tone="secondary" />
      <Text variant="bodyStrong" align="center">
        {t('customers.map.unavailable')}
      </Text>
      <Text variant="caption" tone="secondary" align="center">
        {t(searchOn ? 'customers.map.unavailableBody' : 'customers.map.unavailableBodyNoSearch')}
      </Text>
      {children}
    </View>
  );
});

export default MapView;

export interface MarkerProps {
  coordinate: { latitude: number; longitude: number };
  title?: string;
  description?: string;
  /** Ignored: the stub's marker is a line of text. */
  pinColor?: string;
  /** Ignored, with `onDragEnd`: there is no pin to drag. */
  draggable?: boolean;
  onDragEnd?: (event: MapCoordinateEvent) => void;
}

/** The chosen spot as text: "Delivery spot · 31.5204, 74.3587". */
export function Marker({ coordinate, title }: MarkerProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.marker}>
      <Icon name="map" size={20} tone="onBrand" />
      <Text variant="label" tone="onBrand">
        {t('customers.map.selected', {
          label: title ?? t('customers.map.selectedDefault'),
          lat: ltr(coordinate.latitude.toFixed(4)),
          lng: ltr(coordinate.longitude.toFixed(4)),
        })}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    minHeight: 160,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.sunken,
    padding: space.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  marker: {
    marginTop: space.sm,
    paddingVertical: space.xs,
    paddingHorizontal: space.md,
    backgroundColor: colors.brand,
    borderRadius: radius.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    alignSelf: 'center',
  },
});
