import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { HeaderBackButton } from '@react-navigation/elements';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConfirmationRecipientOption, ConfirmationView } from '@smartfleet/shared-types';
import { useIdempotencyKey } from '../../../api/client';
import { isNetworkError, toApiError, toUserMessage, type ApiError } from '../../../api/errors';
import { POLL_MS, qk } from '../../../api/keys';
import { useAppConfig } from '../../../hooks/useAppConfig';
import { useFocusedInterval } from '../../../hooks/useFocusedInterval';
import type { DriverStackParams } from '../../../navigation/DriverStack';
import {
  ActionLine,
  Button,
  ConfirmSheet,
  EmptyState,
  QueryBoundary,
  Text,
  motion,
  resolveStatus,
  space,
  useToast,
} from '../../../ui';
import { playScanFeedback } from '../../../ui/scan';
import {
  DriverScreen,
  NextStepButton,
  NoticeStrip,
  StepFrame,
  StepSkeleton,
  useCallOfficeAction,
  usePullToRefresh,
} from '../components';
import { useTripFinish } from '../FinishTripSheet';
import { fetchTrip, refreshTrip } from '../tripApi';
import { customerNameOf, findStop, orderOf, stepPosition, type TripDetail } from '../tripModel';
import { fetchConfirmation, finishWithoutAnswer, pickRecipient, sendConfirmation, useRecipientChoice } from './confirmApi';
import { okModel, type OkModel } from './customerOkModel';
import { RecipientRow } from './RecipientRow';
import { RecipientSheet } from './RecipientSheet';
import { chosenRecipient, isUsable, recipientInput, someoneElseErrorPlace } from './recipientRows';
import { SomeoneElseSheet } from './SomeoneElseSheet';

type Nav = NativeStackNavigationProp<DriverStackParams, 'CustomerOk'>;

/** The next sheet opens once the last one has slid away: never a sheet on top of a sheet (rulebook §7.4). */
const SHEET_SWAP_MS = motion.sheet + 80;

/** No confirmation to show (switched off, none for this order): the step says "Visit done" and goes on. */
const OFF_CODES: ReadonlySet<string> = new Set(['FEATURE_DISABLED', 'NOT_FOUND', 'PERMISSION_DENIED', 'CONFIRM_NOT_READY']);

/** A send refused because the link, the trip, the count or the numbers changed: the view is read again. */
const REFETCH_CODES: ReadonlySet<string> = new Set([
  'CONFIRM_CLOSED',
  'SCAN_TRIP_CLOSED',
  'CONFIRM_SEND_LIMIT',
  'CONFLICT_STALE_STATE',
  'CLIENT_PHONE_IS_STAFF',
  'CLIENT_PHONE_INVALID',
]);

type Channel = 'WHATSAPP' | 'SMS';
type OkSheet = 'sendTo' | 'someoneElse' | 'noAnswer';

/**
 * b1208 "Customer's OK" (confirm §2.7, contacts §2.15, U-21, U-24; BUILD_SPEC §5.1): after a visit, while customer
 * confirmation is on, the driver asks the customer to confirm. "Ask Sana to confirm"; the phases NOT_SENT ·
 * WAITING · ANSWERED · CLOSED · LINK_CLOSED (customerOkModel.ts); the "Send to" row (the view's default, or the
 * driver's pick, kept for the app run); "Send on WhatsApp" (opens WhatsApp with the message, or the picker when
 * nobody usable is chosen); "Text message" only when a text can reach the number; "2 of 5 sent"; "No sends left.
 * The office can send it."; the rare "Finish without answer". `GET /orders/:id/confirmation` every 5 s while the
 * link is open and the screen is on; a long buzz when the answer lands. Each send has one Idempotency-Key per
 * intent, so a retry after a lost answer never sends twice. The back arrow says "Back to trip". No money, and the
 * driver never sees the customer's note.
 */
export function CustomerOkScreen() {
  const { t } = useTranslation();
  const navigation = useNavigation<Nav>();
  const { params } = useRoute<RouteProp<DriverStackParams, 'CustomerOk'>>();
  const tripId = params?.tripId ?? '';
  const stopId = params?.stopId ?? '';
  const queryClient = useQueryClient();
  const toast = useToast();
  const callOffice = useCallOfficeAction();
  const { config } = useAppConfig();
  const finish = useTripFinish(tripId);
  const on = config.features.confirmations;
  const [sheet, setSheet] = useState<OkSheet | null>(null);
  const nextSheet = useRef<OkSheet | null>(null);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sending, setSending] = useState<Channel | null>(null);
  const [sendError, setSendError] = useState<ApiError | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (swapTimer.current) clearTimeout(swapTimer.current);
    };
  }, []);

  const trip = useQuery<TripDetail, ApiError>({
    queryKey: qk.trip(tripId),
    queryFn: () => fetchTrip(tripId),
    enabled: tripId !== '',
    refetchInterval: useFocusedInterval(POLL_MS.trip),
  });
  const data = trip.data;
  const stop = data ? findStop(data, stopId) : null;
  const order = data && stop ? orderOf(data, stop) : null;
  const orderId = stop?.orderId ?? '';
  const name = customerNameOf(stop, order, t);

  const poll = useFocusedInterval(POLL_MS.customerOk, on && orderId !== '');
  const confirmation = useQuery<ConfirmationView, ApiError>({
    queryKey: qk.driver.confirmation(orderId),
    queryFn: () => fetchConfirmation(orderId),
    enabled: on && orderId !== '',
    // Only while the link is open: an answered or closed step doesn't change by itself.
    refetchInterval: (query) => (query.state.data?.status === 'PENDING' ? poll : false),
  });
  const pull = usePullToRefresh(trip.refetch, confirmation.refetch);
  const refetchView = confirmation.refetch;
  const view = confirmation.data;
  const off =
    !on || (view === undefined && confirmation.isError && OFF_CODES.has(String(toApiError(confirmation.error).code)));

  const kept = useRecipientChoice((state) => (orderId ? state.byOrder[orderId] : undefined)) ?? null;
  const chosen = view ? chosenRecipient(view.recipientOptions ?? [], kept, view.defaultRecipientKey) : null;
  const model = view ? okModel(view, chosen, name, t) : null;

  // "Step 2 of 3" like the visit, and a back arrow that says where it goes.
  const headerTitle = data && stop ? t('common.step', stepPosition(data, stop.id)) : '';
  const backLabel = t('driver.steps.backToTrip');
  useLayoutEffect(() => {
    navigation.setOptions({
      title: headerTitle,
      headerLeft: (props) => (
        <HeaderBackButton
          tintColor={props.tintColor}
          labelVisible={false}
          onPress={() => navigation.navigate('Trip', { tripId })}
          accessibilityLabel={backLabel}
          testID="driver.customerOk.back"
        />
      ),
    });
  }, [navigation, headerTitle, backLabel, tripId]);

  // The answer landing (or the step closing) changes the trip's chips and the finish line: read the trip again,
  // and the answer gets the long buzz.
  const phase = model?.phase ?? null;
  const lastPhase = useRef(phase);
  useEffect(() => {
    const before = lastPhase.current;
    lastPhase.current = phase;
    if (before === null || phase === null || before === phase) return;
    if (phase === 'ANSWERED') playScanFeedback('complete');
    if (phase === 'ANSWERED' || phase === 'CLOSED') void refreshTrip(queryClient, tripId);
  }, [phase, queryClient, tripId]);

  // One key per send intent (the channel and who it goes to): a retry after a lost answer replays it.
  const whatsappKey = useIdempotencyKey([orderId, 'WHATSAPP', chosen?.key ?? null]);
  const textKey = useIdempotencyKey([orderId, 'SMS', chosen?.key ?? null]);

  /** Closes the open sheet; the next one (if any) opens once it has slid away. */
  const closeSheet = () => {
    setSheet(null);
    const next = nextSheet.current;
    nextSheet.current = null;
    if (next) swapTimer.current = setTimeout(() => setSheet(next), SHEET_SWAP_MS);
  };

  const setView = (next: ConfirmationView) => queryClient.setQueryData<ConfirmationView>(qk.driver.confirmation(orderId), next);

  /** "Send on WhatsApp" / "Text message": to the chosen number, else the picker first. */
  const send = async (channel: Channel) => {
    if (!view || sending) return;
    const recipient = chosen && isUsable(chosen) ? recipientInput(chosen) : null;
    if (!recipient) {
      setSheet('sendTo');
      return;
    }
    const key = channel === 'WHATSAPP' ? whatsappKey : textKey;
    setSending(channel);
    setSendError(null);
    try {
      const result = await sendConfirmation(orderId, { channel, recipient }, key.key);
      key.renew();
      setView(result.view);
      void refreshTrip(queryClient, tripId);
      // WhatsApp opens with the message ready; the driver presses Send there.
      if (channel === 'WHATSAPP' && result.whatsappUrl) await Linking.openURL(result.whatsappUrl).catch(() => undefined);
    } catch (thrown) {
      const error = toApiError(thrown);
      if (REFETCH_CODES.has(String(error.code))) void refetchView();
      // The second number or the person is gone: the view's default takes over.
      if (error.code === 'CONFLICT_STALE_STATE') useRecipientChoice.getState().forget(orderId);
      if (mounted.current) setSendError(error);
    } finally {
      if (mounted.current) setSending(null);
    }
  };

  const pick = (option: ConfirmationRecipientOption) => {
    useRecipientChoice.getState().choose(orderId, option);
    setSendError(null);
  };

  /** "Someone else" → `POST …/recipients` NEW; the person is saved and becomes the one the link goes to. */
  const saveSomeoneElse = async (person: { name: string; phone: string }) => {
    try {
      const option = await pickRecipient(orderId, { kind: 'NEW', name: person.name, phone: person.phone });
      useRecipientChoice.getState().choose(orderId, option);
      setSendError(null);
      void refetchView();
      closeSheet();
    } catch (thrown) {
      const error = toApiError(thrown);
      // The link closed or the trip ended meanwhile: say so and close.
      if (!isNetworkError(error) && someoneElseErrorPlace(String(error.code)) === 'CLOSE') {
        toast.show({ message: toUserMessage(error, t), tone: 'neutral' });
        void refetchView();
        closeSheet();
        return;
      }
      throw error;
    }
  };

  /** "Finish without answer" → `POST …/no-answer`; answered meanwhile: the answer shows instead. */
  const confirmNoAnswer = async () => {
    try {
      setView(await finishWithoutAnswer(orderId));
    } catch (thrown) {
      const error = toApiError(thrown);
      if (error.code === 'CONFIRM_ALREADY_ANSWERED') {
        void refetchView();
        toast.show({ message: toUserMessage(error, t), tone: 'neutral' });
        return;
      }
      throw error;
    }
  };

  const notFound = data === undefined && trip.isError && toApiError(trip.error).code === 'NOT_FOUND';
  let footer: ReactNode = null;
  if (notFound) {
    footer = <Button label={t('driver.trip.backHome')} onPress={() => navigation.navigate('Home')} testID="driver.customerOk.backHome" />;
  } else if (data && (off || (model ? model.footer === 'NEXT' : confirmation.isError))) {
    // The next step: nothing (more) to send, or the confirmation can't be read now (its banner offers Try again).
    footer = (
      <>
        <ActionLine error={sendError} />
        <View testID="driver.customerOk.next">
          <NextStepButton trip={data} from="step" onFinish={finish.ask} />
        </View>
      </>
    );
  } else if (data && model) {
    footer = (
      <>
        <ActionLine error={sendError} />
        <Button
          label={t('driver.ok.btn.whatsapp')}
          icon="whatsApp"
          loading={sending === 'WHATSAPP'}
          loadingLabel={t('driver.ok.btn.sending')}
          onPress={() => void send('WHATSAPP')}
          testID="driver.customerOk.whatsApp"
        />
      </>
    );
  }

  return (
    <DriverScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh} footer={footer}>
      {notFound ? (
        <EmptyState icon="truck" title={t('errors.NOT_FOUND')} />
      ) : (
        <QueryBoundary query={trip} skeleton={<StepSkeleton />} errorAction={callOffice} offlineAction={callOffice}>
          {(tripView) => {
            const current = findStop(tripView, stopId);
            if (!current) return <EmptyState icon="truck" title={t('driver.steps.missing.title')} />;
            const title = t('driver.ok.title', { name: customerNameOf(current, orderOf(tripView, current), t) });
            if (off) {
              return (
                <StepFrame
                  title={title}
                  count={<NoticeStrip tone="success" icon="ok" message={t('driver.steps.visitDone')} testID="driver.customerOk.strip" />}
                  testID="driver.customerOk"
                />
              );
            }
            return (
              <QueryBoundary query={confirmation} skeleton={<StepSkeleton />} errorAction={callOffice} offlineAction={callOffice}>
                {(okView) => (
                  <OkBody
                    title={title}
                    model={okModel(okView, chosen, name, t)}
                    chosen={chosen}
                    customerName={name}
                    sending={sending}
                    onSendTo={() => setSheet('sendTo')}
                    onSend={(channel) => void send(channel)}
                    onNoAnswer={() => setSheet('noAnswer')}
                  />
                )}
              </QueryBoundary>
            );
          }}
        </QueryBoundary>
      )}

      <RecipientSheet
        visible={sheet === 'sendTo'}
        options={view?.recipientOptions ?? []}
        selectedKey={chosen?.key ?? null}
        customerName={name}
        onPick={pick}
        onSomeoneElse={() => {
          nextSheet.current = 'someoneElse';
        }}
        onClose={closeSheet}
      />
      <SomeoneElseSheet
        visible={sheet === 'someoneElse'}
        onSave={saveSomeoneElse}
        onBack={() => {
          nextSheet.current = 'sendTo';
          closeSheet();
        }}
        onClose={closeSheet}
      />
      <ConfirmSheet
        visible={sheet === 'noAnswer'}
        title={t('driver.ok.noAnswer.title')}
        body={t('driver.ok.noAnswer.body')}
        confirmLabel={t('driver.ok.noAnswer.confirm')}
        confirmLoadingLabel={t('driver.steps.sending')}
        cancelLabel={t('driver.ok.noAnswer.keep')}
        onConfirm={confirmNoAnswer}
        onClose={closeSheet}
        testID="driver.sheet.noAnswer"
      />
      {finish.sheets}
    </DriverScreen>
  );
}

interface OkBodyProps {
  title: string;
  model: OkModel;
  chosen: ConfirmationRecipientOption | null;
  customerName: string;
  sending: Channel | null;
  onSendTo: () => void;
  onSend: (channel: Channel) => void;
  onNoAnswer: () => void;
}

/** The step in StepFrame's order: the title, the state strip, the "Send to" row and the sends, the rare action. */
function OkBody({ title, model, chosen, customerName, sending, onSendTo, onSend, onNoAnswer }: OkBodyProps) {
  const { t } = useTranslation();
  let strip: ReactNode = null;
  if (model.strip) {
    // ANSWERED takes the answer chip's look and words (green all received, amber partly or a note, red not received).
    const look = model.strip.answer ? resolveStatus('answer', model.strip.answer, t) : null;
    strip = (
      <NoticeStrip
        tone={look?.tone ?? model.strip.tone}
        icon={(look ? look.icon : model.strip.icon) ?? undefined}
        message={look?.label ?? model.strip.message}
        detail={model.strip.detail ?? undefined}
        testID="driver.customerOk.strip"
      />
    );
  } else if (model.warning) {
    strip = <NoticeStrip tone="warning" icon="warn" message={model.warning} testID="driver.customerOk.strip" />;
  }

  const textButton = model.textButton ? (
    <Button
      label={t('driver.ok.btn.sms')}
      icon="sms"
      variant="secondary"
      loading={sending === 'SMS'}
      loadingLabel={t('driver.ok.btn.sending')}
      onPress={() => onSend('SMS')}
      style={model.whatsappAgain ? styles.half : undefined}
      testID="driver.customerOk.sms"
    />
  ) : null;
  const details =
    model.recipientRow || model.countLine || model.noSends ? (
      <View style={styles.details}>
        {model.recipientRow ? (
          <RecipientRow option={chosen} customerName={customerName} onPress={onSendTo} testID="driver.customerOk.sendTo" />
        ) : null}
        {model.whatsappAgain ? (
          // WAITING: send again, on WhatsApp or by text, side by side (both labels fit in 12 characters).
          <View style={styles.pair}>
            <Button
              label={t('driver.ok.btn.whatsappShort')}
              icon="whatsApp"
              variant="secondary"
              loading={sending === 'WHATSAPP'}
              loadingLabel={t('driver.ok.btn.sending')}
              onPress={() => onSend('WHATSAPP')}
              style={textButton ? styles.half : undefined}
              testID="driver.customerOk.whatsAppAgain"
            />
            {textButton}
          </View>
        ) : (
          textButton
        )}
        {model.countLine ? (
          <Text tabular testID="driver.customerOk.count">
            {model.countLine}
          </Text>
        ) : null}
        {model.noSends ? <Text testID="driver.customerOk.noSends">{t('driver.ok.noSends')}</Text> : null}
      </View>
    ) : null;

  return (
    <StepFrame
      title={title}
      count={strip}
      details={details}
      rare={
        model.finishWithoutAnswer ? (
          <Button
            label={t('driver.ok.noAnswer.open')}
            variant="secondary"
            onPress={onNoAnswer}
            testID="driver.customerOk.noAnswer"
          />
        ) : undefined
      }
      testID="driver.customerOk"
    />
  );
}

const styles = StyleSheet.create({
  details: { gap: space.md },
  pair: { flexDirection: 'row', gap: space.md },
  half: { flex: 1 },
});
