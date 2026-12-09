import { Linking, Pressable, StyleSheet } from 'react-native';
import { telUrl } from '../../../hooks/useAppConfig';
import { colors, Icon, sizes, type IconName } from '../../../ui';

/**
 * A 48 dp round icon button for a row's trailing slot. `label` is what screen readers hear, because the icon
 * carries the meaning. `brand` is the call button's soft brand circle; `plain` has no fill (a row's ×).
 */
export function RowIconButton({
  icon,
  label,
  onPress,
  look = 'brand',
  disabled = false,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  look?: 'brand' | 'plain';
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={sizes.hitSlop}
      android_ripple={{ color: colors.ripple, borderless: true }}
      style={({ pressed }) => [styles.button, look === 'brand' ? styles.brand : null, pressed ? styles.pressed : null]}
    >
      <Icon name={icon} size={24} tone={look === 'brand' ? 'brand' : 'secondary'} />
    </Pressable>
  );
}

/**
 * A 48 dp round call button with the `call` icon, for a row's trailing slot ("Call Sana" on Customers
 * and Order detail, shop spec §K, §T). It opens the dialler with a `tel:` link.
 */
export function CallButton({ phone, label, testID }: { phone: string; label: string; testID?: string }) {
  return <RowIconButton icon="call" label={label} onPress={() => void Linking.openURL(telUrl(phone)).catch(() => undefined)} testID={testID} />;
}

const styles = StyleSheet.create({
  button: {
    width: sizes.iconButton,
    height: sizes.iconButton,
    borderRadius: sizes.iconButton / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brand: { backgroundColor: colors.brandSoft },
  pressed: { backgroundColor: colors.sunken },
});
