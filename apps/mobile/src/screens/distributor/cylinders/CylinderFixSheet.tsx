import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { CylinderMakerDto, StampedCylinderDto } from '@smartfleet/shared-types';
import { formatTestMonth } from '@smartfleet/shared-utils';
import { toApiError, type ApiError } from '../../../api/errors';
import { ActionLine, Button, Card, ChoiceChips, ErrorBanner, layout, ListRow, SheetFrame, SkeletonList, space, Text } from '../../../ui';
import { updateCylinderStamps } from '../shared/api';
import { fieldCodesOf, fixBodyOf, fixProblems, makerChips, type FieldCode, type FixField, type FixValues } from './addCylindersModel';
import { BlockError, fieldWords, SerialField, TareField } from './parts';

/** The chip that opens the full maker list (after this sheet closes: never a sheet on a sheet). */
const MORE = 'more';

export interface FixTarget {
  cylinderId: string;
  /** "FAS 240225": the title. */
  label: string;
  /** Its size now: a size change is sent only when it differs. */
  sizeBefore: string | null;
}

export interface CylinderFixSheetProps {
  visible: boolean;
  target: FixTarget | null;
  /** The form (prefilled with the cylinder's own stamps); null while they load. */
  values: FixValues | null;
  loadError: unknown;
  onRetryLoad: () => void;
  makers: readonly CylinderMakerDto[];
  sizes: readonly { value: string; label: string }[];
  onChange: (values: FixValues) => void;
  /** The T.D row: the host closes this sheet, opens the month sheet, then this one again. */
  onPickDate: () => void;
  /** "More makers": the host closes this sheet, opens the list, then this one again. */
  onMoreMakers: () => void;
  onSaved: (item: StampedCylinderDto) => void;
  onClose: () => void;
}

/**
 * b1208 (change 8, cylinders.md §6.4) the Fix sheet: a cylinder's own stamps, prefilled (from "Added now" or the
 * cylinder's history), with a batch's controls: maker and size chips, the T.D row, the serial and the T.W.
 * [Save] sends `PATCH /cylinders/:id/stamps`; [Go back] closes. After the cylinder first moved the server answers
 * CYLINDER_STAMPS_LOCKED: its words and [Call office] show above the buttons. The month and the full maker list
 * open after this sheet closes (never a sheet on a sheet), and it opens again with what was picked.
 */
export function CylinderFixSheet({
  visible,
  target,
  values,
  loadError,
  onRetryLoad,
  makers,
  sizes,
  onChange,
  onPickDate,
  onMoreMakers,
  onSaved,
  onClose,
}: CylinderFixSheetProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [problems, setProblems] = useState<Partial<Record<FixField, FieldCode>>>({});

  // Each opening starts clean.
  useEffect(() => {
    if (!visible) return;
    setError(null);
    setProblems({});
    setBusy(false);
  }, [visible, target?.cylinderId]);

  const set = (next: Partial<FixValues>) => {
    if (!values) return;
    onChange({ ...values, ...next });
    setProblems({});
    setError(null);
  };

  const save = async () => {
    if (!values || !target || busy) return;
    const found = fixProblems(values);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const item = await updateCylinderStamps(target.cylinderId, fixBodyOf(values, target.sizeBefore));
      onSaved(item);
    } catch (thrown) {
      const failure = toApiError(thrown);
      const fields = failure.code === 'VALIDATION_FAILED' ? fieldCodesOf(failure.details) : null;
      if (fields && (fields.serial || fields.tare) && !fields.other) {
        setProblems({ ...(fields.serial ? { serial: fields.serial } : {}), ...(fields.tare ? { tare: fields.tare } : {}) });
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  };

  const { chips, more } = makerChips(makers, values?.makerId ?? null);

  return (
    <SheetFrame visible={visible} onClose={onClose} busy={busy} testID="cylinders.fix">
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>
        <Text variant="title">{t('cylinders.fix.title', { label: target?.label ?? '' })}</Text>
        {!values ? (
          loadError ? (
            <ErrorBanner error={loadError} onRetry={onRetryLoad} />
          ) : (
            <SkeletonList rows={3} />
          )
        ) : (
          <>
            <View style={styles.group}>
              <Text variant="label">{t('cylinders.batch.maker')}</Text>
              <ChoiceChips<string>
                accessibilityLabel={t('cylinders.batch.maker')}
                columns={2}
                options={[
                  ...chips.map((maker) => ({ value: maker.id, label: maker.name })),
                  ...(more ? [{ value: MORE, label: t('cylinders.batch.moreMakers') }] : []),
                ]}
                value={values.makerId ?? ''}
                onChange={(value) => (value === MORE ? onMoreMakers() : set({ makerId: value }))}
              />
              <BlockError text={problems.maker ? t('cylinders.batch.need.maker') : null} />
            </View>
            <View style={styles.group}>
              <Text variant="label">{t('cylinders.batch.size')}</Text>
              <ChoiceChips<string>
                accessibilityLabel={t('cylinders.batch.size')}
                columns={2}
                options={sizes}
                value={values.cylinderTypeId ?? ''}
                onChange={(value) => set({ cylinderTypeId: value })}
              />
              <BlockError text={problems.size ? t('cylinders.batch.need.size') : null} />
            </View>
            <View style={styles.group}>
              <Card padding={0}>
                <ListRow
                  title={t('cylinders.batch.testDate')}
                  trailing={
                    <Text variant="bodyStrong" tone={values.testDate ? 'default' : 'brand'} tabular>
                      {values.testDate ? formatTestMonth(values.testDate) : t('cylinders.batch.pick')}
                    </Text>
                  }
                  chevron
                  onPress={onPickDate}
                />
              </Card>
              <BlockError text={problems.testDate ? t('cylinders.batch.need.testDate') : null} />
            </View>
            <SerialField value={values.serial} onChangeText={(serial) => set({ serial })} error={fieldWords(problems.serial, t)} />
            <TareField value={values.tare} onChangeText={(tare) => set({ tare })} error={fieldWords(problems.tare, t)} />
          </>
        )}
      </ScrollView>
      <View style={styles.pinned}>
        <ActionLine error={error} inSheet />
        <Button
          label={t('cylinders.fix.save')}
          onPress={() => void save()}
          size="lg"
          loading={busy}
          loadingLabel={t('cylinders.scan.saving')}
          disabled={!values}
          testID="cylinders.fix.save"
        />
        <Button label={t('cylinders.fix.back')} onPress={onClose} size="lg" variant="secondary" disabled={busy} />
      </View>
    </SheetFrame>
  );
}

const styles = StyleSheet.create({
  // The scroll area gives up its height first, so the pinned buttons always show (as ConfirmSheet).
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: layout.gutter, paddingBottom: space.md, gap: space.lg },
  group: { gap: space.sm },
  pinned: { flexShrink: 0, gap: space.sm, paddingHorizontal: layout.gutter, paddingTop: space.sm },
});
