import { useTranslation } from 'react-i18next';
import type { ConfirmationRecipientOption } from '@smartfleet/shared-types';
import { PickerSheet, StatusChip, type PickerItem, type PickerSection } from '../../../ui';
import { recipientRows, SOMEONE_ELSE, type RecipientSheetRow } from './recipientRows';

export interface RecipientSheetProps {
  visible: boolean;
  /** The view's rows (`ConfirmationView.recipientOptions`). */
  options: readonly ConfirmationRecipientOption[];
  /** The current pick (ticked). */
  selectedKey: string | null;
  customerName: string;
  /** A listed row was tapped: a local choice, no request. */
  onPick: (option: ConfirmationRecipientOption) => void;
  /** "Someone else": this sheet closes first, then the screen opens the next one (never a sheet on a sheet). */
  onSomeoneElse: () => void;
  onClose: () => void;
}

/**
 * b1208 (BUILD_SPEC §5.1, contacts §2.15, U-21): "Send to", a PickerSheet over the view's rows: the customer's
 * main number ("0300 1234567 · Customer"), the second number, the saved other people ("0301 2345678 · Other
 * person", with what they answered last), blocked rows with their chip and no tap, the current pick ticked, and
 * "Someone else" last. The rows' words are `recipientRows.ts`; this only renders them.
 */
export function RecipientSheet({ visible, options, selectedKey, customerName, onPick, onSomeoneElse, onClose }: RecipientSheetProps) {
  const { t } = useTranslation();
  const rows = recipientRows(options, selectedKey, customerName, t);
  const item = (row: RecipientSheetRow): PickerItem<string> => {
    const action = row.section === 'ACTION';
    return {
      key: row.key,
      value: row.key,
      title: row.title,
      subtitle: row.subtitle ?? undefined,
      leadingIcon: action ? 'plus' : 'customer',
      selected: row.selected,
      disabled: row.blocked !== null,
      below: row.blocked ? (
        <StatusChip tone="danger" icon="error" label={row.blocked} />
      ) : row.answer ? (
        <StatusChip kind="answer" value={row.answer} />
      ) : undefined,
      tone: action ? 'action' : 'default',
      dividerBefore: action,
    };
  };
  const sections: PickerSection<string>[] = [
    { key: 'customer', items: rows.filter((row) => row.section === 'CUSTOMER').map(item) },
    { key: 'others', title: t('driver.ok.sheet.others'), items: rows.filter((row) => row.section === 'OTHERS').map(item) },
    { key: 'action', items: rows.filter((row) => row.section === 'ACTION').map(item) },
  ];
  return (
    <PickerSheet
      visible={visible}
      title={t('driver.ok.sheet.title')}
      sections={sections}
      onPick={(value) => {
        if (value === SOMEONE_ELSE) {
          onSomeoneElse();
          return;
        }
        const option = options.find((candidate) => candidate.key === value);
        if (option && option.blocked === null) onPick(option);
      }}
      onClose={onClose}
      testID="driver.sheet.sendTo"
    />
  );
}
