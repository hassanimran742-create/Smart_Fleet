import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { formatTestMonth } from '@smartfleet/shared-utils';
import { useOfficeContact } from '../../../hooks/useAppConfig';
import {
  Button,
  Card,
  ChoiceChips,
  FirstLoadState,
  ListRow,
  MonthPickerSheet,
  PickerSheet,
  Screen,
  SegmentedControl,
  SkeletonList,
  space,
  Text,
} from '../../../ui';
import { sizeLabelFromWeight, weightSortKey } from '../shared/format';
import { useShopNavigation } from '../shared/navigation';
import { useCylinderMakers, useCylinderTypes } from '../shared/queries';
import {
  applyLastBatch,
  batchOf,
  firstMissing,
  makerChips,
  type Batch,
  type BatchDraft,
  type BatchField,
  type BatchState,
} from './addCylindersModel';
import { readLastBatch, saveLastBatch } from './lastBatch';
import { ActionChip, BlockError } from './parts';

/** The chip that opens the full maker list. */
const MORE = 'more';
const EMPTY_DRAFT: BatchDraft = { makerId: null, cylinderTypeId: null, testDate: null, state: 'FULL' };

/**
 * b1208 (change 8, cylinders.md §6.2) S22 Add cylinders · batch: one question per block, all taps. The maker
 * (chips, the shop's most used first; with more than 6, "More makers" opens the list; "Maker not here? Call
 * office"), the size, the test date (T.D, a month and a year, from the month sheet) and Full or Empty. "Same as
 * last time" fills the four with one tap; nothing is filled silently. "Start scanning" stays enabled and says
 * what is missing; it remembers the batch and opens S22b.
 */
export function AddCylindersScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const office = useOfficeContact();
  const makers = useCylinderMakers();
  const types = useCylinderTypes();
  const [draft, setDraft] = useState<BatchDraft>(EMPTY_DRAFT);
  const [missing, setMissing] = useState<BatchField | null>(null);
  const [last, setLast] = useState<Batch | null>(null);
  const [monthOpen, setMonthOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void readLastBatch().then((batch) => {
      if (mounted.current) setLast(batch);
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  const sizes = useMemo(
    () =>
      (types.data ?? [])
        .slice()
        .sort((a, b) => weightSortKey(a.weightKg) - weightSortKey(b.weightKg))
        .map((type) => ({ value: type.id, label: sizeLabelFromWeight(type.weightKg, t) })),
    [types.data, t],
  );
  const makerList = makers.data ?? [];
  const { chips, more } = makerChips(makerList, draft.makerId);
  const lastDraft = applyLastBatch(last, makers.data, types.data);
  const offerLast = !!lastDraft && (lastDraft.makerId !== null || lastDraft.cylinderTypeId !== null || lastDraft.testDate !== null);

  const update = (next: Partial<BatchDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setMissing(null);
  };

  const start = () => {
    const gap = firstMissing(draft);
    setMissing(gap);
    const batch = batchOf(draft);
    if (gap || !batch) return;
    void saveLastBatch(batch);
    navigation.navigate('AddCylindersScan', batch);
  };

  return (
    <Screen footer={<Button label={t('cylinders.batch.start')} onPress={start} size="lg" icon="scan" testID="cylinders.start" />}>
      <View style={styles.stack}>
        {offerLast && lastDraft ? (
          <ActionChip
            icon="history"
            label={t('cylinders.batch.sameAsLast')}
            onPress={() => update(lastDraft)}
            testID="cylinders.sameAsLast"
          />
        ) : null}

        <View style={styles.group}>
          <Text variant="label">{t('cylinders.batch.maker')}</Text>
          {makers.data ? (
            chips.length > 0 ? (
              <ChoiceChips<string>
                accessibilityLabel={t('cylinders.batch.maker')}
                columns={2}
                options={[
                  ...chips.map((maker) => ({ value: maker.id, label: maker.name })),
                  ...(more ? [{ value: MORE, label: t('cylinders.batch.moreMakers') }] : []),
                ]}
                value={draft.makerId ?? ''}
                onChange={(value) => (value === MORE ? setMoreOpen(true) : update({ makerId: value }))}
              />
            ) : null
          ) : (
            <FirstLoadState
              error={makers.error}
              isError={makers.isError}
              skeleton={<SkeletonList rows={1} />}
              onRetry={() => void makers.refetch()}
            />
          )}
          <BlockError text={missing === 'maker' ? t('cylinders.batch.need.maker') : null} />
          {office.phone ? (
            <Button
              label={t('cylinders.batch.makerMissing')}
              onPress={office.call}
              icon="call"
              variant="ghost"
              fullWidth={false}
              style={styles.ghost}
            />
          ) : null}
        </View>

        <View style={styles.group}>
          <Text variant="label">{t('cylinders.batch.size')}</Text>
          {types.data ? (
            <ChoiceChips<string>
              accessibilityLabel={t('cylinders.batch.size')}
              columns={2}
              options={sizes}
              value={draft.cylinderTypeId ?? ''}
              onChange={(value) => update({ cylinderTypeId: value })}
            />
          ) : (
            <FirstLoadState
              error={types.error}
              isError={types.isError}
              skeleton={<SkeletonList rows={1} />}
              onRetry={() => void types.refetch()}
            />
          )}
          <BlockError text={missing === 'size' ? t('cylinders.batch.need.size') : null} />
        </View>

        <View style={styles.group}>
          <Card padding={0}>
            <ListRow
              title={t('cylinders.batch.testDate')}
              trailing={
                <Text variant="bodyStrong" tone={draft.testDate ? 'default' : 'brand'} tabular>
                  {draft.testDate ? formatTestMonth(draft.testDate) : t('cylinders.batch.pick')}
                </Text>
              }
              chevron
              onPress={() => setMonthOpen(true)}
              testID="cylinders.testDate"
            />
          </Card>
          <BlockError text={missing === 'testDate' ? t('cylinders.batch.need.testDate') : null} />
        </View>

        <View style={styles.group}>
          <Text variant="label">{t('cylinders.batch.state')}</Text>
          <SegmentedControl<BatchState>
            accessibilityLabel={t('cylinders.batch.state')}
            options={[
              { value: 'FULL', label: t('cylinders.state.FULL') },
              { value: 'EMPTY', label: t('cylinders.state.EMPTY') },
            ]}
            value={draft.state}
            onChange={(state) => update({ state })}
          />
        </View>
      </View>

      <MonthPickerSheet
        visible={monthOpen}
        value={draft.testDate}
        onDone={(testDate) => {
          update({ testDate });
          setMonthOpen(false);
        }}
        onClose={() => setMonthOpen(false)}
        testID="cylinders.month"
      />
      <PickerSheet<string>
        visible={moreOpen}
        title={t('cylinders.batch.maker')}
        items={makerList.map((maker) => ({
          key: maker.id,
          value: maker.id,
          title: maker.name,
          subtitle: maker.shortName,
          selected: maker.id === draft.makerId,
        }))}
        onPick={(makerId) => update({ makerId })}
        onClose={() => setMoreOpen(false)}
        testID="cylinders.makers"
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.xl },
  group: { gap: space.sm },
  ghost: { paddingHorizontal: space.sm, marginStart: -space.sm },
});
