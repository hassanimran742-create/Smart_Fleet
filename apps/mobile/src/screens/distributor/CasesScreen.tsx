import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { CaseDto, Page } from '@smartfleet/shared-types';
import type { ApiError } from '../../api/errors';
import { qk } from '../../api/keys';
import { whenTranslate } from '../../i18n';
import {
  colors,
  EmptyState,
  FirstLoadState,
  Icon,
  layout,
  ListRow,
  resolveStatus,
  Screen,
  SkeletonList,
  space,
  StatusChip,
  Text,
} from '../../ui';
import { caseRowOf, type CaseChip } from './cases/caseRows';
import { fetchMyCases } from './shared/api';
import { rowTime } from './shared/format';
import { useShopNavigation } from './shared/navigation';
import { usePullRefresh, useRefetchOnReturn } from './shared/refresh';
import { StaleNotice } from './shared/StaleNotice';

/**
 * [Inc 2] S15 Customer problems (UX_MOBILE §7.3; Inc 2/3 spec §2.7): the shop's open problems
 * (`GET /alerts/mine?type=CASES`), WhatsApp-like: the customer's name, the grey line, the time on the
 * right and the chip below; a row opens its order. No footer: the office closes problems; the shop only
 * reads them.
 *
 * b1208 (U-20, U-30): every kind, with its own grey line and chip (`cases/caseRows.ts`): a customer's
 * answer as before; "AG-0142 · Took back 1 of 3" with "Customer had none"; "AG-0142 · Finished without
 * answer" (or "No answer by trip end", "No answer, link expired") with "Not confirmed"; and "Other person:
 * Ali" under an answer from another person. Reached from Home whatever the confirmation switch.
 */
export function CasesScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const cases = useQuery<Page<CaseDto>, ApiError>({ queryKey: qk.cases.mine, queryFn: fetchMyCases });
  const pull = usePullRefresh(cases.refetch);
  useRefetchOnReturn(cases.refetch);
  const items = cases.data?.items ?? [];

  return (
    <Screen scroll={false} padded={false}>
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          cases.isError && cases.data ? (
            <View style={styles.header}>
              <StaleNotice updatedAt={cases.dataUpdatedAt} onRetry={() => void cases.refetch()} />
            </View>
          ) : null
        }
        renderItem={({ item }) => <CaseRow item={item} onPress={() => navigation.navigate('OrderDetail', { orderId: item.order.id })} />}
        ItemSeparatorComponent={Divider}
        ListEmptyComponent={
          <View style={styles.empty}>
            {!cases.data ? (
              <FirstLoadState
                error={cases.error}
                isError={cases.isError}
                skeleton={<SkeletonList rows={3} />}
                onRetry={() => void cases.refetch()}
              />
            ) : (
              <EmptyState icon="ok" title={t('home.cases.empty')} />
            )}
          </View>
        }
        refreshControl={
          <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} colors={[colors.brand]} tintColor={colors.brand} />
        }
      />
    </Screen>
  );
}

/** The chip's words, for screen readers. */
function chipLabel(chip: CaseChip, t: TFunction): string {
  if (chip.kind === 'unknown') return t('stages.unknown');
  return resolveStatus(chip.kind, chip.value, t)?.label ?? t('stages.unknown');
}

/** One problem: who, then what (the order and why), the time on the right, the chip below. */
function CaseRow({ item, onPress }: { item: CaseDto; onPress: () => void }) {
  const { t } = useTranslation();
  const row = caseRowOf(item, t);
  const time = rowTime(item.openedAt, whenTranslate);
  const spoken = [row.title, row.subtitle, time, chipLabel(row.chip, t), row.other].filter(Boolean).join(', ');
  return (
    <ListRow
      title={row.title}
      subtitle={row.subtitle}
      accessibilityLabel={spoken}
      trailing={
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {time}
        </Text>
      }
      below={
        <>
          {row.chip.kind === 'unknown' ? (
            <StatusChip tone="neutral" label={t('stages.unknown')} />
          ) : (
            <StatusChip kind={row.chip.kind} value={row.chip.value} />
          )}
          {row.other ? (
            <View style={styles.other}>
              <Icon name="warn" size={16} tone="warning" />
              <Text variant="caption" tone="warning">
                {row.other}
              </Text>
            </View>
          ) : null}
        </>
      }
      onPress={onPress}
      chevron
    />
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  content: { paddingBottom: space.xxl, flexGrow: 1 },
  header: { padding: layout.gutter },
  empty: { padding: layout.gutter },
  divider: { height: 1, backgroundColor: colors.border },
  // "Other person: Ali" on its own line, under the chip.
  other: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexBasis: '100%' },
});
