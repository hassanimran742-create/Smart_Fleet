import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { CameraView, type BarcodeScanningResult } from 'expo-camera';
import { Icon } from '../Icon';
import { Text } from '../Text';
import { colors, layout, radius, sizes, space } from '../tokens';
import { cameraHeightFor } from './cameraHeight';

/** The 4 dp frame over the preview in a result's colour: `ok` green, `error` red. */
export type QrFrameTone = 'ok' | 'error';

export interface QrReaderProps {
  /** True while the camera may run (permission granted, the screen shown and in the foreground, nothing paused). */
  active: boolean;
  /** Each QR read, with the label's text (the caller's loop ignores repeats). */
  onRead: (text: string) => void;
  /** The result frame; none while idle. */
  frameTone?: QrFrameTone | null;
  /** The block's height; by default the scanner's (`cameraHeightFor` of the window). */
  height?: number;
  /** The camera could not start: the block says so. */
  failed?: boolean;
  /** Called when the camera fails to start. */
  onFailed?: () => void;
  /** While the camera isn't running: true says "Starting camera…" (the permission's answer is awaited). */
  starting?: boolean;
  /** The torch, when the caller keeps it; otherwise the reader keeps its own. */
  torch?: boolean;
  onTorchChange?: (on: boolean) => void;
}

/**
 * Keeps the screen on while mounted (rulebook §9.3). `expo-keep-awake` is in the 0.1.0 binary as a
 * dependency of `expo`; the require is guarded the way expo's own dev tools load it, so a build
 * without the native module only loses the keep-awake, never the camera.
 */
const useKeepScreenOn: () => void = (() => {
  try {
    const { useKeepAwake } = require('expo-keep-awake') as typeof import('expo-keep-awake');
    // No tag: each panel gets its own, so one leaving never turns off the next one's.
    return () => useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  } catch {
    return () => undefined;
  }
})();

function KeepScreenOn() {
  useKeepScreenOn();
  return null;
}

/**
 * b1208: the camera block of the scanner, taken out of ScanPanel so other screens (the shop's Add cylinders) read
 * QR labels the same way: QR codes only, the torch button, the result frame, and the screen kept on while it runs.
 * While the camera isn't running it is a plain dark block, "Starting camera…" or "Camera didn't start".
 */
export function QrReader({ active, onRead, frameTone, height, failed = false, onFailed, starting = false, torch, onTorchChange }: QrReaderProps) {
  const { t } = useTranslation();
  const { height: windowHeight } = useWindowDimensions();
  const blockHeight = height ?? cameraHeightFor(windowHeight);
  const [ownTorch, setOwnTorch] = useState(false);
  const torchOn = torch ?? ownTorch;
  const setTorch = (on: boolean) => {
    if (onTorchChange) onTorchChange(on);
    else setOwnTorch(on);
  };
  // Stable while `onRead` is, so the preview's scan handler isn't swapped on every render.
  const onBarcodeScanned = useCallback((result: BarcodeScanningResult) => onRead(result.data ?? ''), [onRead]);
  const frameColour = frameTone === 'ok' ? colors.scanOk : frameTone === 'error' ? colors.scanError : null;
  return (
    <View style={[styles.camera, { height: blockHeight }]} accessible={active} accessibilityLabel={active ? t('scan.camera.label') : undefined}>
      {active ? (
        <>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            enableTorch={torchOn}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={onBarcodeScanned}
            onMountError={() => onFailed?.()}
          />
          <KeepScreenOn />
          {frameColour ? <View pointerEvents="none" style={[styles.frame, { borderColor: frameColour }]} /> : null}
          <Pressable
            onPress={() => setTorch(!torchOn)}
            accessibilityRole="button"
            accessibilityLabel={torchOn ? t('scan.torch.turnOff') : t('scan.torch.turnOn')}
            accessibilityState={{ checked: torchOn }}
            hitSlop={sizes.hitSlop}
            style={[styles.torch, torchOn ? styles.torchOn : null]}
          >
            <Icon name="torch" size={24} tone={torchOn ? 'brand' : 'onBrand'} />
          </Pressable>
        </>
      ) : (
        <View style={styles.cameraIdle}>
          {failed ? (
            <>
              <Icon name="error" size={32} tone="onBrand" />
              <Text tone="onBrand" align="center">
                {t('scan.camera.failed')}
              </Text>
            </>
          ) : starting ? (
            // Paused (a sheet is open, the screen is hidden) it is a plain dark block; it says
            // "Starting camera…" only while the permission's answer is awaited.
            <>
              <ActivityIndicator color={colors.onBrand} />
              <Text tone="onBrand" align="center">
                {t('scan.camera.starting')}
              </Text>
            </>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  camera: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: colors.text,
  },
  cameraIdle: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    padding: layout.cardPadding,
  },
  // A static frame over the preview, so the preview itself never moves.
  frame: { ...StyleSheet.absoluteFillObject, borderWidth: 4, borderRadius: radius.lg },
  torch: {
    position: 'absolute',
    top: space.sm,
    end: space.sm,
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: sizes.iconButton / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.scrim,
  },
  torchOn: { backgroundColor: colors.surface },
});
