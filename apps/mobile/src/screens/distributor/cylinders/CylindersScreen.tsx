import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import type { StoreStockDto } from '@smartfleet/shared-types';
import { useAppConfig } from '../../../hooks/useAppConfig';
import { Button, Card, EmptyState, Icon, QueryBoundary, Screen, SkeletonCard, space, Text } from '../../../ui';
import { useShopNavigation } from '../shared/navigation';
import { useStoreStock } from '../shared/queries';
import { usePullRefresh, useRefetchOnReturn } from '../shared/refresh';
import { stockLines } from './addCylindersModel';

/**
 * b1208 (change 8, cylinders.md §6.1) S21 Cylinders: what is in the shop's store (`GET /store/stock`, refreshed
 * when the screen shows again): the card "In your store" with one line per size ("11.8 kg · 12 full · 3 empty"),
 * and "12 with old labels" · "Scan them to add stamps." while some have no stamps (they are scanned in Add
 * cylinders). The one main button is "Add cylinders", only while shops may add them (`features.addCylinders`,
 * off against an older server). No money anywhere.
 */
export function CylindersScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const { config } = useAppConfig();
  const stock = useStoreStock();
  const pull = usePullRefresh(stock.refetch);
  useRefetchOnReturn(stock.refetch);
  const canAdd = config.features.addCylinders;
  const add = () => navigation.navigate('AddCylinders');

  return (
    <Screen
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
      footer={canAdd ? <Button label={t('cylinders.add')} onPress={add} size="lg" icon="plus" testID="cylinders.add" /> : undefined}
    >
      <QueryBoundary
        query={stock}
        skeleton={<SkeletonCard lines={3} />}
        isEmpty={(data: StoreStockDto) => data.total === 0}
        empty={
          <EmptyState
            icon="cylinder"
            title={t('cylinders.empty')}
            action={canAdd ? { label: t('cylinders.add'), onPress: add, icon: 'plus' } : undefined}
          />
        }
      >
        {(data) => <StockBody stock={data} />}
      </QueryBoundary>
    </Screen>
  );
}

function StockBody({ stock }: { stock: StoreStockDto }) {
  const { t } = useTranslation();
  const lines = stockLines(stock, t);
  const oldLabels = stock.needsStamps ?? 0;
  return (
    <View style={styles.stack}>
      <Card>
        <View style={styles.lines}>
          <Text variant="label" tone="secondary">
            {t('cylinders.inStore')}
          </Text>
          {lines.map((line) => (
            <Text key={line.key} variant="bodyStrong">
              {line.text}
            </Text>
          ))}
        </View>
      </Card>
      {oldLabels > 0 ? (
        <Card>
          <View style={styles.row} accessible>
            <Icon name="info" size={24} tone="brand" />
            <View style={styles.flex}>
              <Text variant="bodyStrong">{t('cylinders.oldLabels', { count: oldLabels })}</Text>
              <Text tone="secondary">{t('cylinders.oldLabelsHint')}</Text>
            </View>
          </View>
        </Card>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
  lines: { gap: space.xs },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  flex: { flex: 1 },
});
