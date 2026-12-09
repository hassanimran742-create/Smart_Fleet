import { useTranslation } from 'react-i18next';
import { StyleSheet } from 'react-native';
import type { ConfirmationRecipientOption } from '@smartfleet/shared-types';
import { ListRow, colors, radius } from '../../../ui';
import { recipientLine } from './recipientRows';

export interface RecipientRowProps {
  /** Who the link goes to now; null: nobody usable is chosen yet ("Pick a number"). */
  option: ConfirmationRecipientOption | null;
  customerName: string;
  /** Opens the "Send to" sheet. */
  onPress: () => void;
  testID?: string;
}

/**
 * b1208 (confirm §2.7, contacts §2.15): the "Send to" row of Customer's OK: "To Sana · 0300 1234567", with "Second
 * number" or "Other person" under it, and a chevron that opens the "Send to" sheet. With nobody usable chosen:
 * "Pick a number". The words come from `recipientRows.ts`.
 */
export function RecipientRow({ option, customerName, onPress, testID }: RecipientRowProps) {
  const { t } = useTranslation();
  const line = recipientLine(option, customerName, t);
  return (
    <ListRow
      title={line.title}
      subtitle={line.subtitle ?? undefined}
      leadingIcon="customer"
      chevron
      onPress={onPress}
      accessibilityHint={t('driver.ok.sheet.title')}
      style={styles.row}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create({
  row: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
});
