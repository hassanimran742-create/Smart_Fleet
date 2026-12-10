import Constants, { ExecutionEnvironment } from 'expo-constants';
import RealMapView, { Marker as RealMarker } from 'react-native-maps';
import StubMapView, { Marker as StubMarker } from './MapStub';

/**
 * The map every screen imports, instead of react-native-maps: the real Google map when this APK carries
 * a Maps key, else the MapStub card. The native MapView crashes the app when the APK has no key, and only
 * the build knows: app.config.ts sets `extra.mapsEnabled` when it writes a key into the shop app's
 * manifest. Importing react-native-maps without a key is safe; only drawing its map crashes.
 *
 * Expo Go carries Expo's own Maps key, so a developer there sees the real map.
 */
export const MAPS_ENABLED: boolean =
  Constants.expoConfig?.extra?.mapsEnabled === true || Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

// The stub takes the same props and ref calls the screens use (MapStub.tsx), so the screens keep
// react-native-maps' types either way.
const MapView = (MAPS_ENABLED ? RealMapView : StubMapView) as typeof RealMapView;
type MapView = RealMapView;

export const Marker = (MAPS_ENABLED ? RealMarker : StubMarker) as typeof RealMarker;
export type { MapPressEvent, MarkerDragStartEndEvent } from 'react-native-maps';

export default MapView;
