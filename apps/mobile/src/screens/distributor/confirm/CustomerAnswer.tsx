import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { ConfirmationView, OrderDto } from '@smartfleet/shared-types';
import type { ApiError } from '../../../api/errors';
import { useAppConfig } from '../../../hooks/useAppConfig';
import { useFocusedInterval } from '../../../hooks/useFocusedInterval';
import { whenTranslate } from '../../../i18n';
import { Card, colors, ErrorBanner, Icon, Skeleton, sizes, space, StatusChip, Text } from '../../../ui';
import { fetchConfirmation } from '../shared/api';
import { lineTime } from '../shared/format';
import { shopKeys } from '../shared/keys';
import { useShopNavigation } from '../shared/navigation';
import { AnsweredByLine } from './AnsweredByLine';
import { cardLineText, cardModel, type CardLine, type CardModel } from './cardModel';

/** The card refetches every 20 seconds while the link is open and the order is on screen. */
const CONFIRM_POLL_MS = 20_000;

export interface CustomerAnswer {
  /** The confirmation once loaded (the delivered and taken-back lines read it too). */
  view: ConfirmationView | undefined;
  /** The card, under the status block; null when the order has no confirmation to show. */
  card: ReactNode;
  /** b1208: always null. The shop only watches: the card has no button of its own (U-30). */
  footer: ReactNode;
  /** b1208: always null (no Send link sheet, no "Make a new link?"). */
  overlays: ReactNode;
}

/**
 * [Inc 2] The customer answer on a delivered order (CUSTOMER_PAGE §10), only while `features.confirmations` is
 * on and the order has a confirmation. A record only: no money line.
 *
 * b1208 (changes 4–7; BUILD_SPEC U-30): view-only. The driver sends the link at the door and the office resends
 * it, so the card has no send, share or new-link button, no sheet and no footer. It shows the chip (with "Not
 * confirmed"), who answered and how it came, the note, the last send while not answered, the no-answer line,
 * "The office will look into it.", "Link open until …", and, while the link is open and the customer's number
 * isn't a mobile, "Customer's number looks wrong." with "Fix it" (Edit customer; navigation only). The lines
 * come from `cardModel.ts`. The hook keeps its return shape, so the order screen is unchanged.
 */
export function useCustomerAnswer(order: OrderDto | undefined): CustomerAnswer {
  const navigation = useShopNavigation();
  const { config } = useAppConfig();
  const orderId = order?.id ?? '';
  const enabled = !!order && config.features.confirmations && order.status === 'DELIVERED' && !!order.confirmation;
  const poll = useFocusedInterval(CONFIRM_POLL_MS, enabled);
  const query = useQuery<ConfirmationView, ApiError>({
    queryKey: shopKeys.confirmation(orderId),
    queryFn: () => fetchConfirmation(orderId),
    enabled,
    refetchInterval: (current) => (current.state.data?.status === 'PENDING' ? poll : false),
  });

  const view = enabled ? query.data : undefined;
  const clientPhone = order?.client.phone ?? null;
  const model = useMemo(() => (view ? cardModel(view, { phone: clientPhone }) : null), [view, clientPhone]);
  const clientId = order?.client.id ?? null;
  const fixNumber = () => {
    if (clientId) navigation.navigate('EditCustomer', { clientId });
  };

  const card = enabled ? <AnswerCard query={query} model={model} onFixNumber={fixNumber} /> : null;
  return { view, card, footer: null, overlays: null };
}

/** The card itself: the caption, then the skeleton, the load error, or the chip and its lines. */
function AnswerCard({
  query,
  model,
  onFixNumber,
}: {
  query: UseQueryResult<ConfirmationView, ApiError>;
  model: CardModel | null;
  onFixNumber: () => void;
}) {
  const { t } = useTranslation();
  const view = query.data;

  let body: ReactNode;
  if (!view || !model) {
    body = query.isError ? (
      <ErrorBanner error={t('confirm.loadError')} onRetry={() => void query.refetch()} />
    ) : (
      <View style={styles.skeletons} accessibilityLabel={t('common.loading')}>
        <Skeleton width="55%" height={28} rounded={14} />
        <Skeleton width="85%" />
      </View>
    );
  } else {
    const chip = model.chip;
    body = (
      <>
        <View style={styles.chipRow}>
          {chip.kind === 'notNeeded' ? (
            <StatusChip tone="neutral" label={t('confirm.cancelled')} />
          ) : (
            <StatusChip kind="answer" value={chip.value} />
          )}
          {chip.kind === 'answer' && chip.at ? (
            <Text variant="caption" tone="secondary" style={styles.time}>
              {lineTime(chip.at, whenTranslate)}
            </Text>
          ) : null}
        </View>
        {model.lines.map((line) => (
          <AnswerLine key={line.kind} line={line} onFixNumber={onFixNumber} />
        ))}
      </>
    );
  }

  return (
    <Card testID="confirm.card">
      <View style={styles.stack}>
        <Text variant="label" tone="secondary">
          {t('confirm.title')}
        </Text>
        {body}
      </View>
    </Card>
  );
}

function AnswerLine({ line, onFixNumber }: { line: CardLine; onFixNumber: () => void }) {
  const { t } = useTranslation();
  switch (line.kind) {
    case 'answeredBy':
      return <AnsweredByLine line={line.line} />;
    case 'until':
      return (
        <Text variant="caption" tone="secondary">
          {cardLineText(line, t, whenTranslate)}
        </Text>
      );
    case 'noAnswer':
    case 'officeLooking':
      return <Text tone="secondary">{cardLineText(line, t, whenTranslate)}</Text>;
    case 'numberWrong':
      return (
        <View style={styles.fix}>
          <View style={styles.warnLine}>
            <Icon name="warn" size={20} tone="warning" />
            <Text tone="warning" style={styles.flex}>
              {cardLineText(line, t)}
            </Text>
          </View>
          {/* Navigation only: it opens Edit customer, never a send (U-30 line 8). */}
          <Pressable
            onPress={onFixNumber}
            accessibilityRole="button"
            accessibilityLabel={t('confirm.card.fixNumber')}
            android_ripple={{ color: colors.ripple }}
            style={styles.fixRow}
            testID="confirm.fixNumber"
          >
            <Icon name="edit" size={20} tone="brand" />
            <Text variant="bodyStrong" tone="brand" style={styles.flex}>
              {t('confirm.card.fixNumber')}
            </Text>
            <Icon name="chevron" size={20} tone="brand" />
          </Pressable>
        </View>
      );
    default:
      return <Text>{cardLineText(line, t, whenTranslate)}</Text>;
  }
}

const styles = StyleSheet.create({
  stack: { gap: space.sm },
  flex: { flex: 1 },
  skeletons: { gap: space.sm },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  time: { marginStart: 'auto' },
  warnLine: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs },
  fix: { gap: space.xs },
  // A 48 dp tap row, the words lined up with the card's other lines.
  fixRow: {
    minHeight: sizes.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginHorizontal: -space.sm,
    paddingHorizontal: space.sm,
  },
});
