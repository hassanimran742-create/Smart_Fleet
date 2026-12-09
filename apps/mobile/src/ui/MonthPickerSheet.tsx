import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Button } from './Button';
import { ChoiceChips } from './ChoiceChips';
import { SheetFrame } from './ConfirmSheet';
import {
  hasOlderYears,
  monthPickOf,
  monthPreview,
  MONTH_NUMBERS,
  pagesFor,
  testMonthOf,
  yearChoices,
  type MonthNumber,
  type MonthPick,
} from './monthPickerModel';
import { Text } from './Text';
import { layout, space } from './tokens';

export interface MonthPickerSheetProps {
  visible: boolean;
  /** The month picked before ("YYYY-MM"), or null. */
  value: string | null;
  /** Done: the month as "YYYY-MM". */
  onDone: (value: string) => void;
  onClose: () => void;
  testID?: string;
}

/** The value a year or month chip carries (ChoiceChips takes strings). */
const OLDER = 'older';

/**
 * b1208 (change 8, cylinders.md §6.5): the month sheet for a cylinder's test date (T.D, stamped "12.25"). The
 * phone has no date control (UX_PRINCIPLES §3 "A date"), so this small sheet is the one: the sheet frame, the
 * title "Test date · T.D", "Year" chips (this year and the 11 before, newest first; "Older" adds 12 more),
 * "Month" chips Jan … Dec, the preview "12.25", and Done once both are picked.
 */
export function MonthPickerSheet({ visible, value, onDone, onClose, testID }: MonthPickerSheetProps) {
  const { t } = useTranslation();
  const [pick, setPick] = useState<MonthPick>(() => monthPickOf(value));
  const [pages, setPages] = useState(1);

  // Each opening starts from the month given (or nothing), with its year among the chips.
  useEffect(() => {
    if (!visible) return;
    const start = monthPickOf(value);
    setPick(start);
    setPages(pagesFor(start.year, new Date()));
  }, [visible, value]);

  const now = new Date();
  const years = yearChoices(now, pages);
  const older = hasOlderYears(now, pages);
  const yearOptions = [
    ...years.map((year) => ({ value: String(year), label: String(year) })),
    ...(older ? [{ value: OLDER, label: t('cylinders.testDate.older') }] : []),
  ];
  const monthOptions = MONTH_NUMBERS.map((month) => ({ value: String(month), label: t(`cylinders.testDate.months.m${month}`) }));
  const preview = monthPreview(pick);
  const done = testMonthOf(pick);

  return (
    <SheetFrame visible={visible} onClose={onClose} testID={testID}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {/* The sheet title, as ConfirmSheet and PickerSheet write theirs. */}
        <Text variant="title" accessibilityRole="header">
          {t('cylinders.testDate.title')}
        </Text>
        <View style={styles.group}>
          <Text variant="label">{t('cylinders.testDate.year')}</Text>
          <ChoiceChips<string>
            accessibilityLabel={t('cylinders.testDate.year')}
            columns={4}
            options={yearOptions}
            value={pick.year === null ? '' : String(pick.year)}
            onChange={(next) => {
              if (next === OLDER) setPages((count) => count + 1);
              else setPick((current) => ({ ...current, year: Number(next) }));
            }}
          />
        </View>
        <View style={styles.group}>
          <Text variant="label">{t('cylinders.testDate.month')}</Text>
          <ChoiceChips<string>
            accessibilityLabel={t('cylinders.testDate.month')}
            columns={4}
            options={monthOptions}
            value={pick.month === null ? '' : String(pick.month)}
            onChange={(next) => setPick((current) => ({ ...current, month: Number(next) as MonthNumber }))}
          />
        </View>
        {preview ? (
          <Text variant="title" align="center" tabular accessibilityLiveRegion="polite">
            {preview}
          </Text>
        ) : null}
      </ScrollView>
      <View style={styles.footer}>
        <Button
          label={t('cylinders.testDate.done')}
          onPress={() => {
            if (done) onDone(done);
          }}
          size="lg"
          disabled={!done}
          testID={testID ? `${testID}.done` : undefined}
        />
      </View>
    </SheetFrame>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: layout.gutter, paddingBottom: space.md, gap: space.lg },
  group: { gap: space.sm },
  // Pinned under the scroll area, as ConfirmSheet's buttons are.
  footer: { flexShrink: 0, gap: space.sm, paddingHorizontal: layout.gutter, paddingTop: space.sm },
});
