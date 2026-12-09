import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { CylinderMakerRef } from '@smartfleet/shared-types';
import { useOfficeContact } from '../../hooks/useAppConfig';
import { ltr } from '../bidi';
import { Button } from '../Button';
import { SheetFrame } from '../ConfirmSheet';
import { Text } from '../Text';
import { layout, space } from '../tokens';

export interface PickMakerSheetProps {
  visible: boolean;
  /** The serial the makers share, as the server read it ("240225"). */
  serial: string;
  /** The makers using that serial (the refusal's `details.makers`), by name. */
  makers: readonly CylinderMakerRef[];
  /** A maker was tapped: the panel reads the same cylinder again with it. */
  onPick: (maker: CylinderMakerRef) => void;
  /** "Not now" or Back: the red strip keeps the refusal's words. */
  onClose: () => void;
  testID?: string;
}

/**
 * b1208 (cylinders §7.1): "Which maker?", opened by the scan panel when a read is refused CYLINDER_PICK_MAKER
 * (two makers stamped the same serial). The serial, "check the name on it", one 56 dp button per maker ("Fast
 * Gas · FAS"), then a ghost "Call office" and "Not now". A tap is the driver's (or the shop's) answer: the panel
 * reads the same code again with that maker (`makerId`), a deliberate read. The camera is paused meanwhile.
 * Only maker names show, never another shop's (CYL-017).
 */
export function PickMakerSheet({ visible, serial, makers, onPick, onClose, testID }: PickMakerSheetProps) {
  const { t } = useTranslation();
  const office = useOfficeContact();
  return (
    <SheetFrame visible={visible} onClose={onClose} testID={testID}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <Text variant="title">{t('scan.pickMaker.title')}</Text>
        <Text tone="secondary">{t('scan.pickMaker.body', { serial: ltr(serial) })}</Text>
        <View style={styles.makers}>
          {makers.map((maker) => (
            <Button
              key={maker.id}
              label={t('scan.pickMaker.maker', { name: maker.name, shortName: maker.shortName })}
              icon="cylinder"
              variant="secondary"
              size="lg"
              onPress={() => onPick(maker)}
              testID={testID ? `${testID}.maker.${maker.shortName}` : undefined}
            />
          ))}
        </View>
      </ScrollView>
      <View style={styles.pinned}>
        {office.phone ? (
          <Button
            label={t('common.actions.callOffice')}
            icon="call"
            variant="ghost"
            onPress={() => {
              onClose();
              office.call();
            }}
            testID={testID ? `${testID}.callOffice` : undefined}
          />
        ) : null}
        <Button
          label={t('scan.pickMaker.notNow')}
          variant="ghost"
          onPress={onClose}
          testID={testID ? `${testID}.notNow` : undefined}
        />
      </View>
    </SheetFrame>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: layout.gutter, paddingBottom: space.md, gap: space.md },
  makers: { gap: space.sm },
  pinned: { flexShrink: 0, gap: space.xs, paddingHorizontal: layout.gutter, paddingTop: space.sm },
});
