import { useTranslation } from 'react-i18next';
import { StyleSheet } from 'react-native';
import { ListRow, StatusChip, colors, radius } from '../../ui';
import {
  STEP_ICON,
  answerChipOf,
  answeredByOther,
  customerNameOf,
  cylindersToGive,
  cylindersToTakeBack,
  deliveryOf,
  orderOf,
  stopStepState,
  type TripDetail,
  type TripStop,
} from './tripModel';

export interface DeliverRowProps {
  trip: TripDetail;
  stop: TripStop;
  onPress: () => void;
}

/**
 * One customer's row on the Trip screen (driver spec R3; UX_MOBILE §7.2): "Deliver to {{name}}", the address,
 * "{{count}} cylinders · take back {{back}}" or "{{done}} of {{total}} delivered", and under the title its step
 * chip (REV mobile-ux-05: never beside it, so a long name keeps the row's width). b1208 (confirm §2.7, U-29): a done
 * visit also shows its customer's answer chip (`deriveAnswerChip(stop.confirm)`) beside the step chip; the two
 * wrap under the title. Any visit opens from its row: visits can be done in any order (trips §2.6). b1208 review
 * (OWN-4, owner rule 7): an answer from another person adds the grey "Other person" chip after the answer chip.
 */
export function DeliverRow({ trip, stop, onPress }: DeliverRowProps) {
  const { t } = useTranslation();
  const order = orderOf(trip, stop);
  const give = deliveryOf(stop)?.give;
  const back = cylindersToTakeBack(order);
  const count = give?.neededCount ?? cylindersToGive(order);
  let line: string;
  if (give && give.doneCount > 0) line = t('driver.trip.deliveredOf', { done: give.doneCount, total: give.neededCount });
  else if (back > 0) line = t('driver.trip.cylindersBack', { count, back });
  else line = t('driver.trip.cylinders', { count });
  const answer = stop.status === 'DONE' ? answerChipOf(stop.confirm) : null;
  const byOther = answer !== null && answeredByOther(stop.confirm);
  return (
    <ListRow
      title={t('driver.trip.deliverTo', { name: customerNameOf(stop, order, t) })}
      subtitle={stop.address ?? order?.deliveryAddressLabel ?? undefined}
      meta={line}
      leadingIcon={STEP_ICON.DELIVER}
      below={
        <>
          <StatusChip kind="step" value={stopStepState(trip, stop)} stepIcon={STEP_ICON.DELIVER} />
          {answer ? <StatusChip kind="answer" value={answer} testID={`trip.stop.${stop.id}.answer`} /> : null}
          {byOther ? <StatusChip tone="neutral" label={t('stages.byOther')} testID={`trip.stop.${stop.id}.byOther`} /> : null}
        </>
      }
      chevron
      onPress={onPress}
      style={styles.row}
      testID={`trip.stop.${stop.id}`}
    />
  );
}

const styles = StyleSheet.create({
  row: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
});
