import { useState, type Ref } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View, type TextInput } from 'react-native';
import { isValidationCode } from '@smartfleet/shared-validation';
import { colors, Field, Icon, radius, sizes, space, Text, type IconName } from '../../../ui';

/**
 * b1208 (change 8): small pieces the Add cylinders screens and the Fix sheet share, built from the existing
 * components and tokens only.
 */

/** A one-tap chip that does something ("Same as last time"), as New order's. */
export function ActionChip({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      android_ripple={{ color: colors.ripple }}
      style={styles.chip}
      testID={testID}
    >
      <Icon name={icon} size={20} tone="brand" />
      <Text variant="label" tone="brand" style={styles.chipLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A block's own line when it is missing or wrong ("Pick the maker."), as a field's error line looks. */
export function BlockError({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <View style={styles.error} accessibilityLiveRegion="polite">
      <Icon name="error" size={16} tone="danger" />
      <Text variant="caption" tone="danger" style={styles.flex}>
        {text}
      </Text>
    </View>
  );
}

/** A field code's words (`validation.<CODE>`): "Type the T.W tare weight, like 13.5." */
export function fieldWords(code: string | null | undefined, t: TFunction): string | null {
  if (!code) return null;
  return isValidationCode(code) ? t(`validation.${code}`) : t('errors.VALIDATION_FAILED');
}

/**
 * "Serial · S.NO": a number pad by default, with an ABC / 123 toggle for serials with letters (cylinders §7.1),
 * capitals, 40 characters at most.
 */
export function SerialField({
  value,
  onChangeText,
  error,
  autoFocus,
  letters: lettersProp,
  onLettersChange,
  inputRef,
  testID,
}: {
  value: string;
  onChangeText: (text: string) => void;
  error?: string | null;
  autoFocus?: boolean;
  /** The keyboard, when the caller keeps it. */
  letters?: boolean;
  onLettersChange?: (letters: boolean) => void;
  inputRef?: Ref<TextInput>;
  testID?: string;
}) {
  const { t } = useTranslation();
  const [ownLetters, setOwnLetters] = useState(false);
  const letters = lettersProp ?? ownLetters;
  const toggle = () => {
    if (onLettersChange) onLettersChange(!letters);
    else setOwnLetters(!letters);
  };
  return (
    <Field
      label={t('cylinders.scan.serial')}
      value={value}
      onChangeText={onChangeText}
      keyboardType={letters ? 'default' : 'number-pad'}
      autoCapitalize="characters"
      autoComplete="off"
      maxLength={40}
      autoFocus={autoFocus}
      inputRef={inputRef}
      rightAction={{
        label: letters ? t('cylinders.scan.digits') : t('cylinders.scan.letters'),
        accessibilityLabel: letters ? t('cylinders.scan.digitsA11y') : t('cylinders.scan.lettersA11y'),
        onPress: toggle,
      }}
      error={error}
      testID={testID}
    />
  );
}

/** "Tare weight · T.W" with "kg" after the box: a decimal pad, "e.g. 13.5". */
export function TareField({
  value,
  onChangeText,
  error,
  autoFocus,
  testID,
}: {
  value: string;
  onChangeText: (text: string) => void;
  error?: string | null;
  autoFocus?: boolean;
  testID?: string;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.tare}>
      <Text variant="label">{t('cylinders.scan.tare')}</Text>
      <View style={styles.tareRow}>
        <Field
          accessibilityLabel={t('cylinders.scan.tare')}
          value={value}
          onChangeText={onChangeText}
          keyboardType="decimal-pad"
          placeholder={t('cylinders.scan.tarePlaceholder')}
          maxLength={5}
          autoFocus={autoFocus}
          error={error}
          style={styles.flex}
          testID={testID}
        />
        <View style={styles.unit}>
          <Text tone="secondary">{t('cylinders.scan.kg')}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    minHeight: sizes.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    overflow: 'hidden',
    // As New order's chip: at the largest font the label wraps inside the content width.
    maxWidth: '100%',
  },
  chipLabel: { flexShrink: 1 },
  error: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  flex: { flex: 1 },
  tare: { gap: space.xs },
  // "kg" sits beside the box (not its error line below), centred on it.
  tareRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  unit: { minHeight: sizes.input, justifyContent: 'center' },
});
