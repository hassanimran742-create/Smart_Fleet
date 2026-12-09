import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';
import { useIsFocused, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DELIVERY_FAILURE_REASONS,
  GIVE_SHORT_REASONS,
  TAKE_BACK_SHORT_REASONS,
  type DeliveryFailureReason,
  type GiveShortReason,
  type ReturnState,
  type TakeBackShortReason,
} from '@smartfleet/shared-types';
import { toApiError, type ApiError } from '../../api/errors';
import { newRequestId } from '../../api/ids';
import { POLL_MS, qk } from '../../api/keys';
import { telUrl, useAppConfig } from '../../hooks/useAppConfig';
import { useFocusedInterval } from '../../hooks/useFocusedInterval';
import type { DriverStackParams } from '../../navigation/DriverStack';
import {
  ActionLine,
  Button,
  Card,
  ConfirmSheet,
  CountBar,
  EmptyState,
  Icon,
  ListRow,
  QueryBoundary,
  SegmentedControl,
  StatusChip,
  Text,
  colors,
  ltr,
  motion,
  radius,
  sizes,
  space,
  useToast,
  type ConfirmInput,
  type ConfirmReason,
  type SegmentOption,
} from '../../ui';
import {
  ScanPanel,
  SizeLines,
  answerFromResult,
  askLeaveUnsaved,
  createCameraHold,
  playScanFeedback,
  type CameraHold,
  type RefusalAction,
  type ScanRead,
  type ScanReadMode,
  type ScanRefusal,
  type ScanReply,
  type SizeLine,
} from '../../ui/scan';
import {
  DriverScreen,
  FooterReason,
  NextStepButton,
  NoticeStrip,
  StepFrame,
  StepSkeleton,
  useCallOfficeAction,
  usePullToRefresh,
} from './components';
import { useTripFinish } from './FinishTripSheet';
import { NoLabelSheet } from './NoLabelSheet';
import { sizeOptions, useCylinderTypes } from './sizes';
import {
  applyStopProgress,
  arriveAtStop,
  fetchTrip,
  finishStop,
  lastKnownPosition,
  markNotDelivered,
  postTripScan,
  putUnlabelledReturns,
  refreshTrip,
  refusalProgress,
  undoHandover,
  type FinishStopBody,
  type TripScanAction,
  type UnlabelledItem,
} from './tripApi';
import {
  RETURN_STATES,
  answerChipOf,
  answeredByOther,
  customerNameOf,
  deliveryOf,
  findStop,
  needLines,
  orderOf,
  progressLines,
  stepPosition,
  type DeliveryProgress,
  type TripDetail,
  type TripOrder,
  type TripStop,
} from './tripModel';
import {
  UNDO_INTENT,
  cylinderKey,
  cylinderLabel,
  doneDeliveringState,
  finishBody,
  finishQuestions,
  givenItems,
  opensCustomerOk,
  pinLapsed,
  readNamesItem,
  undoLeavesTakeBack,
  undoModeReducer,
  undoRead,
  visitPhase,
  type GivenItem,
  type TakeBackShortAnswer,
  type VisitPhase,
} from './visitModel';
import { useVisitMemory, useVisitStore } from './visitStore';

type Nav = NativeStackNavigationProp<DriverStackParams, 'Visit'>;

/** The sheets of this screen; one at a time. */
type Sheet = 'notDelivered' | 'short' | 'giveShort' | 'noLabel';

/** Refusals that mean the visit or the trip changed under the driver: the screen reads it again. */
const STALE_CODES: ReadonlySet<string> = new Set(['SCAN_STOP_CLOSED', 'SCAN_TRIP_CLOSED', 'ORDER_INVALID_TRANSITION']);

/** The next sheet opens once the last one has slid away: never a sheet on top of a sheet (rulebook §7.4). */
const SHEET_SWAP_MS = motion.sheet + 80;

/**
 * One visit to a customer (driver spec R5 and R6; UX_MOBILE §7.2), four phases on one screen, the header
 * "Step 2 of 3" throughout:
 * 0. On the way: the address, Maps and "Call {{name}}", what to deliver and take back, "Could not
 *    deliver", and "I've arrived". The camera doesn't run while driving.
 * 1. Deliver: "0 of 3" + "delivered", the camera, one line per size; "Could not deliver" until a
 *    cylinder is given. When the server says every cylinder is given, the visit moves on to Take back by
 *    itself, with the long buzz.
 * 2. Take back: "All 3 delivered", the state tap (Empty | Part-filled | Full, sticky), right under it the
 *    result strip naming the state ("AG-C0031 · Full"), "0 taken back · 3 expected", a shorter camera,
 *    three lists by state and "No label" for returns without a label. "Finish visit" asks why when fewer
 *    came back than expected (rule 7).
 * 3. Done: "Visit done", "Gave 3 · Took back 3" and the states, and the next step's button.
 *
 * b1208 (visit §2.6, U-12.3, U-19), only while `features.partialDelivery` (an older server: the visit as before):
 * - Deliver lists "Delivered · n" with **Undo** per row. Undo is never a bare tap: it puts the step in undo mode
 *   ("Scan AG-C0042 to put it back on the van." and Cancel); the next read, camera or typed, is sent as
 *   UNDO_HANDOVER with the read's own code, entry method and maker. Recorded: "AG-C0042 back on the van" and the
 *   mode ends; a refusal shows its words and the mode stays until Cancel. The footer is "Done delivering": off at
 *   0 given, on from 1; with fewer than ordered it asks why ("Delivered 2 of 3"), and the reason is held on the
 *   phone. "Could not deliver" is locked while any is given: "Undo the delivered ones to use this.".
 * - Take back says "All 3 delivered" or "Delivered 2 of 3" with Edit (back to Deliver); its count reads against
 *   the server's effective expected (U-12.6). The R14 refusal's strip has an Undo that re-sends that very read as
 *   the undo. "Finish visit" asks the give question first, then the take-back one, never a sheet on a sheet.
 * - Finished while customer confirmation is on and the server sent the visit's `confirm`: "Customer's OK"
 *   replaces this screen; done visits show a "Customer's OK" row with the answer chip.
 * - b1208 review (MOB-1): each step has its own scan panel, and a step change removes it with the reads it hasn't
 *   saved yet. So "Done delivering", Edit and the R14 Undo of the last one given ask first while any are left
 *   ("1 scan not saved · Leave now and it's lost." · Leave / Stay and retry), as leaving the screen does (rule 7).
 * - b1208 review (MOB-2): the two steps' panels share the camera's hold, so the label of the last cylinder given,
 *   still in view when Take back comes, is not read again ("Which maker?" twice, or the R14 strip).
 * No money anywhere, and never the link: the driver sends it from Customer's OK.
 */
export function VisitScreen() {
  const { t } = useTranslation();
  const navigation = useNavigation<Nav>();
  const { params } = useRoute<RouteProp<DriverStackParams, 'Visit'>>();
  const tripId = params?.tripId ?? '';
  const stopId = params?.stopId ?? '';
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const toast = useToast();
  const callOffice = useCallOfficeAction();
  const { config } = useAppConfig();
  const finish = useTripFinish(tripId);
  const cylinderTypes = useCylinderTypes();
  const partial = config.features.partialDelivery;
  const memory = useVisitMemory(stopId);
  const pin = partial ? memory.pin : null;
  const held = partial ? memory.giveShort : null;
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [failCode, setFailCode] = useState<string | null>(null);
  // The take-back tap: Empty by default, and it stays until changed (rule 10).
  const [returnState, setReturnState] = useState<ReturnState>('EMPTY');
  const [shortCounts, setShortCounts] = useState<{ taken: number; expected: number }>({ taken: 0, expected: 0 });
  const [giveCounts, setGiveCounts] = useState<{ given: number; ordered: number }>({ given: 0, ordered: 0 });
  const [noLabelStart, setNoLabelStart] = useState<{ cylinderTypeId: string; state: ReturnState } | null>(null);
  const [undo, dispatchUndo] = useReducer(undoModeReducer, null);
  // Why the give sheet is open: "Done delivering" holds the reason; "Finish visit" holds it and goes on.
  const giveFor = useRef<'DONE_DELIVERING' | 'FINISH'>('DONE_DELIVERING');
  const giveHeld = useRef(false);
  // A take-back answer waiting for the give question the server asked (GIVE_SHORT from the take-back sheet's finish).
  const pendingTakeBack = useRef<TakeBackShortAnswer | null>(null);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // b1208 review (MOB-1): the reads the step's scan panel hasn't saved yet ("Not saved", waiting, being sent).
  const unsavedReads = useRef(0);
  const onPendingReads = useCallback((count: number) => {
    unsavedReads.current = count;
  }, []);
  // b1208 review (MOB-1): the camera waits while the screen asks about them.
  const [askingLeave, setAskingLeave] = useState(false);
  // b1208 review (MOB-2): one camera hold for the visit's two scan panels (Deliver and Take back).
  const [cameraHold] = useState<CameraHold>(createCameraHold);

  useEffect(
    () => () => {
      if (swapTimer.current) clearTimeout(swapTimer.current);
    },
    [],
  );

  const trip = useQuery<TripDetail, ApiError>({
    queryKey: qk.trip(tripId),
    queryFn: () => fetchTrip(tripId),
    enabled: tripId !== '',
    refetchInterval: useFocusedInterval(POLL_MS.trip),
  });
  const pull = usePullToRefresh(trip.refetch);

  const data = trip.data;
  const stop = data ? findStop(data, stopId) : null;
  const order = data && stop ? orderOf(data, stop) : null;
  const phase = data && stop ? visitPhase(data, stop, pin) : null;
  const visit = deliveryOf(stop);
  const name = customerNameOf(stop, order, t);
  // The latest visit and undo mode for callbacks that run after a request (the lists, the finish flow).
  const visitRef = useRef(visit);
  visitRef.current = visit;
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  /**
   * b1208 review (MOB-1): a step change the driver makes removes the step's scan panel, and with it the reads it
   * hasn't saved yet. While there are any, it asks first, with the words of leaving the screen (rule 7): true to go
   * on (they are lost), false to stay and retry. The camera waits meanwhile.
   */
  const mayLeaveStep = useCallback(async (): Promise<boolean> => {
    const count = unsavedReads.current;
    if (count === 0) return true;
    setAskingLeave(true);
    try {
      return await askLeaveUnsaved(count, t);
    } finally {
      setAskingLeave(false);
    }
  }, [t]);

  // "Step 2 of 3": where this visit is in the trip.
  const headerTitle = data && stop ? t('common.step', stepPosition(data, stop.id)) : '';
  useLayoutEffect(() => {
    navigation.setOptions({ title: headerTitle });
  }, [navigation, headerTitle]);

  // b1208: the phone's memory of the visit follows the server: a done visit forgets it; an undo that leaves none
  // given drops a Take back pin; a give that became complete drops the held reason.
  const stopStatus = stop?.status;
  const doneCount = visit?.give.doneCount ?? 0;
  const giveComplete = visit?.give.complete === true;
  useEffect(() => {
    if (!stopId || !stopStatus) return;
    const store = useVisitStore.getState();
    const now = store.byStop[stopId];
    if (!now) return;
    if (stopStatus === 'DONE') {
      store.clear(stopId);
      return;
    }
    if (pinLapsed(visitRef.current, now.pin)) store.setPin(stopId, null);
    if (giveComplete && now.giveShort) store.hold(stopId, null);
  }, [stopId, stopStatus, doneCount, giveComplete, memory.pin, memory.giveShort]);

  // Undo mode belongs to the Deliver step.
  useEffect(() => {
    if (phase !== 'DELIVER') dispatchUndo({ type: 'leave' });
  }, [phase]);

  // Every cylinder given: the visit moves on to Take back by itself, with the long buzz (DECIDED). A move the driver
  // made himself ("Done delivering", b1208) needs no buzz.
  const lastPhase = useRef(phase);
  useEffect(() => {
    if (lastPhase.current === 'DELIVER' && phase === 'TAKE_BACK' && pin === null) playScanFeedback('complete');
    lastPhase.current = phase;
  }, [phase, pin]);

  const scanWith = useCallback(
    (action: TripScanAction) =>
      async (read: ScanRead): Promise<ScanReply> => {
        try {
          const result = await postTripScan(tripId, stopId, action, read);
          applyStopProgress(queryClient, tripId, stopId, result.stop?.progress ?? null, result.result === 'RECORDED');
          return answerFromResult(result);
        } catch (thrown) {
          applyStopProgress(queryClient, tripId, stopId, refusalProgress(thrown), false);
          if (STALE_CODES.has(String(toApiError(thrown).code))) void refreshTrip(queryClient, tripId);
          throw thrown;
        }
      },
    [queryClient, tripId, stopId],
  );

  /**
   * b1208 (U-12.3): an undo is a real read: the read's own code and entry method, and its maker (picked, else the
   * tapped row's when the read names that row). The strip names the cylinder now back on the van.
   */
  const sendUndo = useCallback(
    async (read: ScanRead, item: GivenItem | null): Promise<{ reply: ScanReply; label: string }> => {
      try {
        const result = await undoHandover(tripId, stopId, undoRead(read, item));
        applyStopProgress(queryClient, tripId, stopId, result.stop?.progress ?? null, result.result === 'RECORDED');
        const label = result.cylinder.shortCode ?? result.cylinder.code;
        return { reply: answerFromResult(result, t('driver.visit.undone', { shortCode: ltr(label) })), label };
      } catch (thrown) {
        applyStopProgress(queryClient, tripId, stopId, refusalProgress(thrown), false);
        if (STALE_CODES.has(String(toApiError(thrown).code))) void refreshTrip(queryClient, tripId);
        throw thrown;
      }
    },
    [queryClient, tripId, stopId, t],
  );

  // Deliver: a read made in undo mode is the undo (its intent stays on a resend); any other is a hand-over.
  const onGive = useCallback(
    async (read: ScanRead): Promise<ScanReply> => {
      if (read.intent !== UNDO_INTENT) return scanWith('HANDOVER')(read);
      try {
        const { reply, label } = await sendUndo(read, undoRef.current?.item ?? null);
        dispatchUndo({ type: 'answered' });
        toast.show({ message: t('driver.visit.undone', { shortCode: label }), tone: 'success' });
        return reply;
      } catch (thrown) {
        // The mode stays until Cancel: the strip shows why.
        dispatchUndo({ type: 'refused' });
        throw thrown;
      }
    },
    [scanWith, sendUndo, toast, t],
  );
  const onTakeBack = useCallback((read: ScanRead) => scanWith('TAKE_BACK')(read), [scanWith]);

  /**
   * b1208 (visit §2.6): the R14 refusal ("You just delivered this one…") offers Undo in its strip. It re-sends that
   * very read as the undo (a real read, U-12.3) and keeps the driver on Take back. b1208 review (MOB-1): undoing the
   * last one given ends the Take back pin (Deliver comes back), so the panel asks first while reads aren't saved.
   */
  const takeBackRefusalAction = useCallback(
    (refusal: ScanRefusal): RefusalAction | null => {
      if (!partial || refusal.code !== 'SCAN_GIVEN_THIS_VISIT') return null;
      return {
        label: t('driver.visit.undo'),
        icon: 'undo',
        testID: 'visit.takeBack.undo',
        leavesStep: undoLeavesTakeBack(visitRef.current),
        run: async () => {
          useVisitStore.getState().setPin(stopId, 'TAKE_BACK');
          const item = givenItems(visitRef.current).find((candidate) => readNamesItem(refusal.read.code, candidate)) ?? null;
          return (await sendUndo({ ...refusal.read, scanId: newRequestId() }, item)).reply;
        },
      };
    },
    [partial, t, stopId, sendUndo],
  );

  const arrive = useMutation<unknown, ApiError, void>({
    mutationFn: async () => {
      await arriveAtStop(stopId);
      await refreshTrip(queryClient, tripId);
    },
  });

  /**
   * "Finish visit": `POST …/finish {giveShort?, takeBackShort?}`. b1208 (U-19 step 6): with customer confirmation on
   * and the visit's `confirm` in the answer, "Customer's OK" replaces this screen (a double tap's repeat answers
   * the same); otherwise the Done phase.
   */
  const finishVisit = async (body: FinishStopBody) => {
    const result = await finishStop(tripId, stopId, body);
    useVisitStore.getState().clear(stopId);
    if (opensCustomerOk(config.features.confirmations, result)) {
      void refreshTrip(queryClient, tripId);
      navigation.replace('CustomerOk', { tripId, stopId });
      return;
    }
    await refreshTrip(queryClient, tripId);
  };

  const openShortSheet = (current: DeliveryProgress) => {
    setShortCounts({ taken: current.takeBack.count, expected: current.takeBack.expected });
    setSheet('short');
  };

  const openGiveSheet = (reason: 'DONE_DELIVERING' | 'FINISH', counts: { given: number; ordered: number }) => {
    giveFor.current = reason;
    giveHeld.current = false;
    setGiveCounts(counts);
    setSheet('giveShort');
  };

  /**
   * b1208 (visit §2.6): the server counted fewer given than the screen did (an undo whose answer was lost). The trip
   * is read again first, so the screen's copy of the visit is short too and the reason the driver gives isn't dropped
   * as moot; then the give question opens with the server's numbers, once any open sheet has slid away.
   */
  const askGiveAgain = (details: Record<string, unknown>) => {
    const counts = { given: Number(details.given) || 0, ordered: Number(details.ordered) || 0 };
    void refreshTrip(queryClient, tripId).finally(() => {
      swapTimer.current = setTimeout(() => openGiveSheet('FINISH', counts), SHEET_SWAP_MS);
    });
  };

  const visitDone = useMutation<unknown, ApiError, FinishStopBody>({
    mutationFn: (body) => finishVisit(body),
    onError: (error) => {
      // The server counted differently than the screen did: ask why, with its numbers.
      if (error.code === 'TAKE_BACK_SHORT') {
        setShortCounts({ taken: Number(error.details.taken) || 0, expected: Number(error.details.expected) || 0 });
        setSheet('short');
      } else if (error.code === 'GIVE_SHORT') {
        askGiveAgain(error.details);
      } else if (error.code === 'DELIVERY_NONE_GIVEN') {
        // Nothing is given any more (an undo): the visit falls back to Deliver.
        void refreshTrip(queryClient, tripId);
      }
    },
  });

  // A new phase starts clean: the last phase's error line belongs to that phase.
  const resetArrive = arrive.reset;
  const resetDone = visitDone.reset;
  useEffect(() => {
    resetArrive();
    resetDone();
  }, [phase, resetArrive, resetDone]);

  /** "Finish visit" asks its questions one at a time (U-19): why fewer given, then why fewer came back. */
  const pressFinishVisit = () => {
    if (!visit) return;
    const questions = finishQuestions(visit, held);
    if (questions[0] === 'GIVE') {
      openGiveSheet('FINISH', { given: visit.give.doneCount, ordered: visit.give.neededCount });
      return;
    }
    if (questions[0] === 'TAKE_BACK') {
      openShortSheet(visit);
      return;
    }
    visitDone.mutate(finishBody(visit, held, null));
  };

  /**
   * b1208: "Done delivering": all given goes to Take back; fewer asks why first ("Delivered 2 of 3"). b1208 review
   * (MOB-1): with reads not saved yet it asks about them before anything (`mayLeaveStep`), so the give-short sheet's
   * "Done delivering" never drops one either; then it goes on with the visit as it is after the answer.
   */
  const pressDoneDelivering = async () => {
    if (!visitRef.current || !doneDeliveringState(visitRef.current).enabled) return;
    if (!(await mayLeaveStep())) return;
    const current = visitRef.current;
    // Answers that came meanwhile count: the give may be complete now (Take back came by itself), or none left.
    if (!current || phaseRef.current !== 'DELIVER') return;
    const state = doneDeliveringState(current);
    if (!state.enabled) return;
    dispatchUndo({ type: 'leave' });
    if (!state.short) {
      useVisitStore.getState().setPin(stopId, 'TAKE_BACK');
      return;
    }
    openGiveSheet('DONE_DELIVERING', { given: current.give.doneCount, ordered: current.give.neededCount });
  };

  /** The give sheet's "Done delivering": the reason is held on the phone (no request) and Take back comes. */
  const confirmGiveShort = (input: ConfirmInput) => {
    const reasonCode = GIVE_SHORT_REASONS.find((code) => code === input.reasonCode);
    if (!reasonCode) return;
    const store = useVisitStore.getState();
    store.hold(stopId, input.note ? { reasonCode, note: input.note } : { reasonCode });
    store.setPin(stopId, 'TAKE_BACK');
    giveHeld.current = true;
  };

  /**
   * After the give sheet: from "Finish visit", the take-back question next (once it has slid away), else the finish.
   * A take-back answer already given (the take-back sheet's finish the server refused GIVE_SHORT) goes with it.
   */
  const closeGiveSheet = () => {
    setSheet(null);
    const answered = giveHeld.current;
    giveHeld.current = false;
    const takeBack = pendingTakeBack.current;
    pendingTakeBack.current = null;
    if (!answered || giveFor.current !== 'FINISH') return;
    const current = visitRef.current;
    const reason = useVisitStore.getState().byStop[stopId]?.giveShort ?? null;
    if (takeBack) {
      visitDone.mutate(finishBody(current, reason, takeBack));
      return;
    }
    if (current && current.takeBack.count < current.takeBack.expected) {
      swapTimer.current = setTimeout(() => openShortSheet(current), SHEET_SWAP_MS);
      return;
    }
    visitDone.mutate(finishBody(current, reason, null));
  };

  const confirmShort = async (input: ConfirmInput) => {
    const reasonCode = TAKE_BACK_SHORT_REASONS.find((code) => code === input.reasonCode);
    if (!reasonCode) return;
    const takeBackShort: TakeBackShortAnswer = { reasonCode, note: input.note };
    const reason = partial ? (useVisitStore.getState().byStop[stopId]?.giveShort ?? null) : null;
    try {
      await finishVisit(finishBody(visitRef.current, reason, takeBackShort));
    } catch (thrown) {
      const error = toApiError(thrown);
      // b1208 (visit §2.6): fewer given than the screen knew: this sheet closes, the give question opens with the
      // server's numbers, and the finish then goes with both answers.
      if (partial && error.code === 'GIVE_SHORT') {
        pendingTakeBack.current = takeBackShort;
        askGiveAgain(error.details);
        return;
      }
      // Nothing is given any more (an undo): the trip is read again and the visit falls back to Deliver.
      if (partial && error.code === 'DELIVERY_NONE_GIVEN') {
        void refreshTrip(queryClient, tripId);
        return;
      }
      throw thrown;
    }
  };

  const confirmNotDelivered = async (input: ConfirmInput) => {
    if (!order) return;
    const reasonCode = DELIVERY_FAILURE_REASONS.find((code) => code === input.reasonCode);
    if (!reasonCode) return;
    setFailCode(null);
    const position = await lastKnownPosition();
    try {
      await markNotDelivered(order.id, { reasonCode, note: input.note, ...(position ?? {}) });
    } catch (thrown) {
      const error = toApiError(thrown);
      setFailCode(String(error.code));
      // The driver's words for this refusal: the shop cancels an order that hasn't started.
      if (error.code === 'ORDER_NOT_STARTED_USE_CANCEL') throw t('driver.fail.notStarted');
      throw error;
    }
    await refreshTrip(queryClient, tripId);
  };

  const saveNoLabel = async (items: UnlabelledItem[]) => {
    const progress = await putUnlabelledReturns(tripId, stopId, items);
    applyStopProgress(queryClient, tripId, stopId, progress, true);
  };

  const openNoLabel = (start: { cylinderTypeId: string; state: ReturnState } | null) => {
    setNoLabelStart(start);
    setSheet('noLabel');
  };

  const backToTrip = () => navigation.navigate('Trip', { tripId });
  const notFound = data === undefined && trip.isError && toApiError(trip.error).code === 'NOT_FOUND';

  let footer: ReactNode;
  if (notFound) {
    footer = <Button label={t('driver.trip.backHome')} onPress={() => navigation.navigate('Home')} testID="visit.backHome" />;
  } else if (data && !stop) {
    footer = <Button label={t('driver.steps.backToTrip')} onPress={backToTrip} testID="visit.back" />;
  } else if (data && stop) {
    switch (phase) {
      case 'DRIVE':
        footer = (
          <>
            <ActionLine error={arrive.error} />
            <Button
              label={t('driver.steps.drive.arrive')}
              loadingLabel={t('driver.steps.sending')}
              loading={arrive.isPending}
              icon="map"
              onPress={() => arrive.mutate()}
              testID="visit.arrive"
            />
          </>
        );
        break;
      case 'DELIVER': {
        const left = visit ? Math.max(0, visit.give.neededCount - visit.give.doneCount) : 0;
        if (partial && visit) {
          // b1208: "Done delivering", off at 0 given ("3 more to deliver"), on from the first one.
          const state = doneDeliveringState(visit);
          footer = (
            <>
              {!state.enabled && state.left > 0 ? (
                <FooterReason text={t('driver.visit.left', { count: state.left })} testID="visit.left" />
              ) : null}
              <Button
                label={t('driver.visit.doneDelivering')}
                disabled={!state.enabled}
                onPress={() => void pressDoneDelivering()}
                testID="visit.doneDelivering"
              />
            </>
          );
        } else {
          footer = (
            <>
              {left > 0 ? <FooterReason text={t('driver.visit.left', { count: left })} testID="visit.left" /> : null}
              <Button label={t('driver.steps.finishVisit')} disabled onPress={() => undefined} testID="visit.finish" />
            </>
          );
        }
        break;
      }
      case 'TAKE_BACK':
        footer = (
          <>
            <ActionLine
              error={visitDone.error?.code === 'TAKE_BACK_SHORT' || visitDone.error?.code === 'GIVE_SHORT' ? null : visitDone.error}
            />
            <Button
              label={t('driver.steps.finishVisit')}
              loadingLabel={t('driver.steps.sending')}
              loading={visitDone.isPending}
              onPress={pressFinishVisit}
              testID="visit.finish"
            />
          </>
        );
        break;
      case 'CLOSED':
        footer = <Button label={t('driver.steps.backToTrip')} onPress={backToTrip} testID="visit.back" />;
        break;
      default:
        footer = <NextStepButton trip={data} from="step" onFinish={finish.ask} />;
    }
  }

  const failReasons: ConfirmReason[] = DELIVERY_FAILURE_REASONS.map((code: DeliveryFailureReason) => ({
    code,
    label: t(`driver.fail.reason.${code}`),
  }));
  const shortReasons: ConfirmReason[] = TAKE_BACK_SHORT_REASONS.map((code: TakeBackShortReason) => ({
    code,
    label: t(`driver.visit.short.reason.${code}`),
  }));
  const giveReasons: ConfirmReason[] = GIVE_SHORT_REASONS.map((code: GiveShortReason) => ({
    code,
    label: t(`driver.visit.giveShort.reason.${code}`),
  }));
  const unlabelledRows: UnlabelledItem[] = (visit?.takeBack.unlabelled ?? []).map((row) => ({
    cylinderTypeId: row.cylinderTypeId,
    state: row.state,
    count: row.count,
  }));
  const giveSizes = (visit?.give.lines ?? []).map((line) => ({ cylinderTypeId: line.cylinderTypeId, sizeLabel: line.sizeLabel }));
  const readMode: ScanReadMode | null = undo
    ? {
        intent: UNDO_INTENT,
        hint: t('driver.visit.undoScan', { shortCode: ltr(undo.label) }),
        sendLabel: t('driver.visit.undo'),
        icon: 'undo',
      }
    : null;

  return (
    <>
      {/* Keyed by phase: a new phase starts at the top, with its strip and title in view. */}
      <DriverScreen key={phase ?? 'none'} refreshing={pull.refreshing} onRefresh={pull.onRefresh} footer={footer}>
        {notFound ? (
          <EmptyState icon="truck" title={t('errors.NOT_FOUND')} />
        ) : (
          <QueryBoundary query={trip} skeleton={<StepSkeleton />} errorAction={callOffice} offlineAction={callOffice}>
            {(view) => {
              const current = findStop(view, stopId);
              if (!current) return <EmptyState icon="truck" title={t('driver.steps.missing.title')} />;
              return (
                <VisitBody
                  trip={view}
                  stop={current}
                  phase={visitPhase(view, current, pin)}
                  partial={partial}
                  returnState={returnState}
                  onReturnState={setReturnState}
                  allowTyped={config.features.typedCylinderNumber}
                  cameraActive={focused && sheet === null && !askingLeave}
                  onPendingReads={onPendingReads}
                  cameraHold={cameraHold}
                  mayLeaveStep={mayLeaveStep}
                  onGive={onGive}
                  onTakeBack={onTakeBack}
                  takeBackRefusalAction={takeBackRefusalAction}
                  readMode={readMode}
                  undoKey={undo ? cylinderKey(undo.item) : null}
                  onUndo={(item, label) => dispatchUndo({ type: 'enter', item, label })}
                  onUndoCancel={() => dispatchUndo({ type: 'cancel' })}
                  onEdit={() => useVisitStore.getState().setPin(stopId, 'DELIVER')}
                  onNotDelivered={() => {
                    setFailCode(null);
                    setSheet('notDelivered');
                  }}
                  onNoLabel={openNoLabel}
                  onCustomerOk={() => navigation.navigate('CustomerOk', { tripId, stopId })}
                />
              );
            }}
          </QueryBoundary>
        )}
      </DriverScreen>

      <ConfirmSheet
        visible={sheet === 'notDelivered'}
        title={t('driver.fail.title', { name })}
        body={t('driver.steps.bringBack')}
        reasons={failReasons}
        requireReason
        noteForOther
        noteLabel={t('driver.fail.note')}
        confirmLabel={t('driver.fail.confirm')}
        confirmLoadingLabel={t('driver.steps.sending')}
        confirmTone="danger"
        cancelLabel={t('driver.fail.cancel')}
        errorAction={failCode === 'ORDER_NOT_STARTED_USE_CANCEL' ? callOffice : undefined}
        onConfirm={confirmNotDelivered}
        onClose={() => setSheet(null)}
        testID="visit.failSheet"
      />

      {/* b1208 (visit §2.6): "Delivered 2 of 3" · Why? · no request: the reason is held until "Finish visit". */}
      <ConfirmSheet
        visible={sheet === 'giveShort'}
        title={t('driver.visit.giveShort.title', { given: ltr(String(giveCounts.given)), ordered: ltr(String(giveCounts.ordered)) })}
        reasons={giveReasons}
        requireReason
        noteForOther
        noteLabel={t('driver.visit.giveShort.note')}
        confirmLabel={t('driver.visit.giveShort.confirm')}
        cancelLabel={t('driver.visit.giveShort.cancel')}
        onConfirm={confirmGiveShort}
        onClose={closeGiveSheet}
        testID="visit.giveShortSheet"
      />

      <ConfirmSheet
        visible={sheet === 'short'}
        title={t('driver.visit.short.title', { taken: ltr(String(shortCounts.taken)), expected: ltr(String(shortCounts.expected)) })}
        reasons={shortReasons}
        requireReason
        noteForOther
        noteLabel={t('driver.visit.short.note')}
        confirmLabel={t('driver.visit.short.confirm')}
        confirmLoadingLabel={t('driver.steps.sending')}
        cancelLabel={t('driver.visit.short.cancel')}
        onConfirm={confirmShort}
        onClose={() => setSheet(null)}
        testID="visit.shortSheet"
      />

      <NoLabelSheet
        visible={sheet === 'noLabel'}
        sizes={sizeOptions(giveSizes, cylinderTypes, t)}
        rows={unlabelledRows}
        start={noLabelStart}
        onSave={saveNoLabel}
        onClose={() => setSheet(null)}
      />

      {finish.sheets}
    </>
  );
}

interface VisitBodyProps {
  trip: TripDetail;
  stop: TripStop;
  phase: VisitPhase;
  /** b1208: the server knows short deliveries and Undo (`features.partialDelivery`). */
  partial: boolean;
  returnState: ReturnState;
  onReturnState: (state: ReturnState) => void;
  allowTyped: boolean;
  /** False while a sheet is open or the screen is hidden: the camera stops. */
  cameraActive: boolean;
  /** b1208 review (MOB-1): the step panel's reads not saved yet. */
  onPendingReads: (count: number) => void;
  /** b1208 review (MOB-2): the camera's hold, shared by the two steps' panels. */
  cameraHold: CameraHold;
  /** b1208 review (MOB-1): asks first while the step's reads aren't saved; true to change step. */
  mayLeaveStep: () => Promise<boolean>;
  onGive: (read: ScanRead) => Promise<ScanReply>;
  onTakeBack: (read: ScanRead) => Promise<ScanReply>;
  takeBackRefusalAction: (refusal: ScanRefusal) => RefusalAction | null;
  /** b1208: the Deliver step's undo mode, for the panel. */
  readMode: ScanReadMode | null;
  /** The row in undo mode. */
  undoKey: string | null;
  onUndo: (item: GivenItem, label: string) => void;
  onUndoCancel: () => void;
  onEdit: () => void;
  onNotDelivered: () => void;
  onNoLabel: (start: { cylinderTypeId: string; state: ReturnState } | null) => void;
  onCustomerOk: () => void;
}

/** The visit's content in StepFrame's fixed order, by phase. */
function VisitBody({
  trip,
  stop,
  phase,
  partial,
  returnState,
  onReturnState,
  allowTyped,
  cameraActive,
  onPendingReads,
  cameraHold,
  mayLeaveStep,
  onGive,
  onTakeBack,
  takeBackRefusalAction,
  readMode,
  undoKey,
  onUndo,
  onUndoCancel,
  onEdit,
  onNotDelivered,
  onNoLabel,
  onCustomerOk,
}: VisitBodyProps) {
  const { t } = useTranslation();
  const order = orderOf(trip, stop);
  const name = customerNameOf(stop, order, t);
  const deliverTitle = t('driver.trip.deliverTo', { name });
  const visit = deliveryOf(stop);
  const giveLines = visit?.give.lines ?? [];
  const distributorCode = order?.distributor?.code ?? null;

  switch (phase) {
    case 'DRIVE': {
      const back = visit?.takeBack.expected ?? 0;
      const lines: SizeLine[] = needLines(giveLines, t);
      if (back > 0) lines.push({ key: 'takeBack', text: t('driver.steps.takeBack.count', { count: back }), secondary: true });
      return (
        <StepFrame
          title={deliverTitle}
          subtitle={stop.address ?? order?.deliveryAddressLabel ?? undefined}
          details={
            <>
              <OnTheWayButtons stop={stop} order={order} name={name} />
              {lines.length > 0 ? (
                <Card>
                  <SizeLines lines={lines} testID="visit.sizes" />
                </Card>
              ) : null}
            </>
          }
          rare={<NotDeliveredButton onPress={onNotDelivered} />}
          testID="visit.drive"
        />
      );
    }
    case 'DELIVER': {
      const given = visit?.give.doneCount ?? 0;
      return (
        <StepFrame
          title={deliverTitle}
          count={
            visit ? (
              <CountBar
                count={visit.give.doneCount}
                total={visit.give.neededCount}
                verb={t('scan.verb.HANDOVER')}
                testID="visit.count"
              />
            ) : null
          }
          scan={
            <ScanPanel
              key="HANDOVER"
              step="HANDOVER"
              onScan={onGive}
              active={cameraActive}
              allowTyped={allowTyped}
              readMode={partial ? readMode : null}
              onPendingChange={onPendingReads}
              cameraHold={cameraHold}
              testID="visit.scan"
            >
              {partial && readMode ? (
                <Button
                  label={t('driver.visit.undoCancel')}
                  variant="ghost"
                  fullWidth={false}
                  onPress={onUndoCancel}
                  testID="visit.undoCancel"
                />
              ) : null}
              {giveLines.filter((line) => line.needed > 0).length > 1 ? (
                <SizeLines lines={progressLines(giveLines, t)} testID="visit.sizes" />
              ) : null}
              {partial && visit ? (
                <DeliveredList items={givenItems(visit)} distributorCode={distributorCode} undoKey={undoKey} onUndo={onUndo} />
              ) : null}
            </ScanPanel>
          }
          rare={
            <>
              <CallCustomerButton order={order} name={name} />
              <NotDeliveredButton
                onPress={onNotDelivered}
                locked={given > 0}
                lockedText={partial ? t('driver.visit.lockedUndo') : t('driver.visit.locked')}
              />
            </>
          }
          testID="visit.deliver"
        />
      );
    }
    case 'TAKE_BACK': {
      const complete = visit?.give.complete !== false;
      // b1208 review (MOB-1): Edit asks first while take-back reads aren't saved (Deliver replaces this panel).
      const pressEdit = () => {
        void mayLeaveStep().then((leave) => {
          if (leave) onEdit();
        });
      };
      // b1208: after a short give, "Delivered 2 of 3" (neutral); with Undo there, Edit goes back to Deliver.
      const notice = complete ? (
        <NoticeStrip
          tone="success"
          icon="ok"
          message={t('driver.visit.allDelivered', { count: visit?.give.neededCount ?? 0 })}
          action={partial ? { label: t('driver.visit.edit'), icon: 'edit', accessibilityLabel: t('driver.visit.editA11y'), onPress: pressEdit, testID: 'visit.edit' } : undefined}
          testID="visit.delivered"
        />
      ) : (
        <NoticeStrip
          tone="neutral"
          icon="ok"
          message={t('driver.visit.deliveredOf', {
            given: ltr(String(visit?.give.doneCount ?? 0)),
            ordered: ltr(String(visit?.give.neededCount ?? 0)),
          })}
          action={partial ? { label: t('driver.visit.edit'), icon: 'edit', accessibilityLabel: t('driver.visit.editA11y'), onPress: pressEdit, testID: 'visit.edit' } : undefined}
          testID="visit.delivered"
        />
      );
      return (
        <StepFrame
          notice={notice}
          title={t('driver.steps.takeBack.title', { name })}
          control={<StateTap value={returnState} onChange={onReturnState} />}
          // The strip "AG-C0031 · Full" sits right under the state tap, then the count and a shorter
          // camera, so a wrong tap is caught at once on a 360×640 phone too (review23 ux-03).
          scan={
            <ScanPanel
              key="TAKE_BACK"
              step="TAKE_BACK"
              onScan={onTakeBack}
              returnState={returnState}
              active={cameraActive}
              allowTyped={allowTyped}
              resultFirst
              refusalAction={takeBackRefusalAction}
              onPendingChange={onPendingReads}
              cameraHold={cameraHold}
              beforeCamera={
                visit ? (
                  <CountBar
                    mode="soft"
                    count={visit.takeBack.count}
                    total={visit.takeBack.expected}
                    verb={t('scan.verb.TAKE_BACK')}
                    testID="visit.count"
                  />
                ) : null
              }
              testID="visit.scan"
            >
              {visit ? <TakeBackLists visit={visit} distributorCode={distributorCode} onEditRow={onNoLabel} /> : null}
              <Button
                label={t('driver.visit.noLabel.open')}
                icon="cylinder"
                variant="ghost"
                fullWidth={false}
                onPress={() => onNoLabel(null)}
                testID="visit.noLabel"
              />
            </ScanPanel>
          }
          rare={<CallCustomerButton order={order} name={name} />}
          testID="visit.takeBack"
        />
      );
    }
    case 'DONE': {
      // "1 empty · 2 part-filled · 0 full" says what came back: with nothing taken back it would be all zeros.
      const lines = visit
        ? [
            t('driver.visit.done.gave', { given: ltr(String(visit.give.doneCount)), taken: ltr(String(visit.takeBack.count)) }),
            ...(visit.takeBack.count > 0
              ? [
                  t('driver.visit.done.states', {
                    empty: ltr(String(visit.takeBack.byState.EMPTY)),
                    part: ltr(String(visit.takeBack.byState.PART_FILLED)),
                    full: ltr(String(visit.takeBack.byState.FULL)),
                  }),
                ]
              : []),
          ]
        : undefined;
      // b1208 (confirm §2.7): the customer's OK, with its answer chip; none while confirmation is off. b1208 review
      // (OWN-4, owner rule 7): an answer from another person adds the grey "Other person" chip.
      const answer = answerChipOf(stop.confirm);
      const byOther = answeredByOther(stop.confirm);
      return (
        <StepFrame
          title={deliverTitle}
          count={<NoticeStrip tone="success" icon="ok" message={t('driver.steps.visitDone')} lines={lines} testID="visit.state" />}
          details={
            stop.confirm ? (
              <ListRow
                title={t('driver.ok.row')}
                leadingIcon="customer"
                below={
                  answer ? (
                    <>
                      <StatusChip kind="answer" value={answer} />
                      {byOther ? <StatusChip tone="neutral" label={t('stages.byOther')} testID="visit.customerOk.byOther" /> : null}
                    </>
                  ) : undefined
                }
                chevron
                onPress={onCustomerOk}
                style={styles.okRow}
                testID="visit.customerOk"
              />
            ) : undefined
          }
          testID="visit.done"
        />
      );
    }
    case 'NOT_DELIVERED':
      return (
        <StepFrame
          title={deliverTitle}
          count={
            <NoticeStrip
              tone="danger"
              icon="error"
              message={t('stages.step.NOT_DELIVERED')}
              detail={t('driver.steps.bringBack')}
              testID="visit.state"
            />
          }
          details={<SizeLines lines={needLines(giveLines, t)} testID="visit.sizes" />}
          testID="visit.notDelivered"
        />
      );
    case 'CANCELLED':
      return (
        <StepFrame
          title={deliverTitle}
          count={
            <NoticeStrip
              tone="neutral"
              message={t('stages.step.CANCELLED')}
              detail={t('driver.steps.bringBack')}
              testID="visit.state"
            />
          }
          details={<SizeLines lines={needLines(giveLines, t)} testID="visit.sizes" />}
          testID="visit.cancelled"
        />
      );
    default:
      return (
        <StepFrame
          title={deliverTitle}
          count={<NoticeStrip tone="neutral" message={t('driver.steps.closed')} testID="visit.state" />}
          testID="visit.closed"
        />
      );
  }
}

/** "This cylinder is:" Empty | Part-filled | Full (56 dp), read before the count; the choice is sticky. */
function StateTap({ value, onChange }: { value: ReturnState; onChange: (state: ReturnState) => void }) {
  const { t } = useTranslation();
  const options: SegmentOption<ReturnState>[] = RETURN_STATES.map((state) => ({
    value: state,
    label: t(`scan.state.${state}`),
    icon: state === 'EMPTY' ? 'empty' : state === 'PART_FILLED' ? 'partFilled' : 'full',
  }));
  return (
    <View style={styles.stateTap}>
      <Text variant="label">{t('scan.state.label')}</Text>
      <SegmentedControl options={options} value={value} onChange={onChange} accessibilityLabel={t('scan.state.label')} />
    </View>
  );
}

/**
 * b1208 (visit §2.6): "Delivered · 2", the cylinders handed over on this visit, oldest first, each with Undo (48 dp
 * at least; the driver's 56). Undo enters undo mode for that row: nothing moves until the cylinder is read.
 */
function DeliveredList({
  items,
  distributorCode,
  undoKey,
  onUndo,
}: {
  items: readonly GivenItem[];
  distributorCode: string | null;
  undoKey: string | null;
  onUndo: (item: GivenItem, label: string) => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <View style={styles.list} accessibilityRole="list" testID="visit.deliveredList">
      <Text variant="heading" tabular>
        {t('driver.groupCount', { group: t('driver.visit.delivered'), n: ltr(String(items.length)) })}
      </Text>
      {items.map((item) => {
        const label = cylinderLabel(item, distributorCode);
        const key = cylinderKey(item);
        return (
          <View key={key} style={[styles.itemRow, styles.givenRow]} testID={`visit.given.${key}`}>
            <Icon name="cylinder" size={24} tone="brand" />
            <Text variant="bodyStrong" tabular style={styles.fill}>
              {t('driver.visit.item', { shortCode: ltr(label), size: item.sizeLabel })}
            </Text>
            <Button
              label={t('driver.visit.undo')}
              icon="undo"
              variant="secondary"
              fullWidth={false}
              disabled={undoKey === key}
              accessibilityLabel={t('driver.visit.undoA11y', { shortCode: label })}
              onPress={() => onUndo(item, label)}
              testID={`visit.undo.${key}`}
            />
          </View>
        );
      })}
    </View>
  );
}

/**
 * The taken-back cylinders in three lists, Empty · Part-filled · Full (empty lists hidden): each headed
 * by its state and count ("Part-filled · 2"), with rows "AG-C0012 · 11.8 kg" and, for returns with no
 * label, "No label · 2 × 11.8 kg", which a tap opens to change. b1208 (cylinders §7.2): the server's label
 * ("FAS 240225"), the old number as the fallback; rows keyed by the label (two makers may share a serial).
 */
function TakeBackLists({
  visit,
  distributorCode,
  onEditRow,
}: {
  visit: DeliveryProgress;
  distributorCode: string | null;
  onEditRow: (start: { cylinderTypeId: string; state: ReturnState }) => void;
}) {
  const { t } = useTranslation();
  const groups = RETURN_STATES.map((state) => ({
    state,
    items: visit.takeBack.items.filter((item) => item.state === state),
    unlabelled: visit.takeBack.unlabelled.filter((row) => row.state === state && row.count > 0),
  })).filter((group) => group.items.length > 0 || group.unlabelled.length > 0);
  if (groups.length === 0) return null;

  return (
    <View style={styles.lists} testID="visit.lists">
      {groups.map((group) => {
        const count = group.items.length + group.unlabelled.reduce((sum, row) => sum + row.count, 0);
        return (
          <View key={group.state} style={styles.list} accessibilityRole="list">
            <Text variant="heading" tabular>
              {t('driver.groupCount', { group: t(`scan.state.${group.state}`), n: ltr(String(count)) })}
            </Text>
            {group.items.map((item) => (
              <View key={cylinderKey(item)} style={styles.itemRow} accessible>
                <Icon name="cylinder" size={24} tone="brand" />
                <Text variant="bodyStrong" tabular style={styles.fill}>
                  {t('driver.visit.item', { shortCode: ltr(cylinderLabel(item, distributorCode)), size: item.sizeLabel })}
                </Text>
              </View>
            ))}
            {group.unlabelled.map((row) => (
              <Button
                key={`${row.cylinderTypeId}:${row.state}`}
                label={t('driver.visit.noLabel.row', { count: row.count, size: row.sizeLabel })}
                icon="cylinder"
                variant="secondary"
                onPress={() => onEditRow({ cylinderTypeId: row.cylinderTypeId, state: row.state })}
                testID={`visit.unlabelled.${row.cylinderTypeId}.${row.state}`}
              />
            ))}
          </View>
        );
      })}
    </View>
  );
}

/**
 * "Could not deliver" (R6): secondary, last, 24 dp below the rest (never beside "Finish visit"). Once a
 * cylinder is given it is off, with the line why under it (b1208: "Undo the delivered ones to use this.").
 */
function NotDeliveredButton({ onPress, locked = false, lockedText }: { onPress: () => void; locked?: boolean; lockedText?: string }) {
  const { t } = useTranslation();
  return (
    <View style={styles.notDelivered}>
      <Button
        label={t('driver.fail.open')}
        icon="error"
        variant="secondary"
        disabled={locked}
        onPress={onPress}
        testID="visit.notDelivered"
      />
      {locked ? (
        <Text align="center" testID="visit.locked">
          {lockedText ?? t('driver.visit.locked')}
        </Text>
      ) : null}
    </View>
  );
}

/** On the way (D8): "Maps" when the stop has a pin, "Call {{name}}" when the trip has the phone. */
function OnTheWayButtons({ stop, order, name }: { stop: TripStop; order: TripOrder | null; name: string }) {
  const { t } = useTranslation();
  const location = stop.location;
  const phone = order?.client?.phone ?? null;
  const mapsLabel = t('driver.steps.drive.map');
  const callLabel = t('driver.steps.callCustomer', { name });
  if (!location && !phone) return null;
  // Side by side only when both labels have 12 characters or fewer (rulebook §7.2); else stacked.
  const sideBySide = mapsLabel.length <= 12 && callLabel.length <= 12;
  return (
    <View style={sideBySide ? styles.pair : styles.stacked} testID="visit.onTheWay">
      {location ? (
        <Button
          label={mapsLabel}
          accessibilityLabel={t('driver.steps.drive.mapA11y')}
          icon="navigate"
          variant="secondary"
          onPress={() =>
            void Linking.openURL(
              `https://www.google.com/maps/dir/?api=1&destination=${location.lat},${location.lng}`,
            ).catch(() => undefined)
          }
          style={sideBySide ? styles.half : undefined}
          testID="visit.map"
        />
      ) : null}
      {phone ? (
        <Button
          label={callLabel}
          icon="call"
          variant="secondary"
          onPress={() => void Linking.openURL(telUrl(phone)).catch(() => undefined)}
          style={sideBySide ? styles.half : undefined}
          testID="visit.callCustomer"
        />
      ) : null}
    </View>
  );
}

/** "Call {{name}}" at the customer (DECIDED), when the trip has the customer's phone. */
function CallCustomerButton({ order, name }: { order: TripOrder | null; name: string }) {
  const { t } = useTranslation();
  const phone = order?.client?.phone ?? null;
  if (!phone) return null;
  return (
    <Button
      label={t('driver.steps.callCustomer', { name })}
      icon="call"
      variant="secondary"
      onPress={() => void Linking.openURL(telUrl(phone)).catch(() => undefined)}
      testID="visit.callCustomer"
    />
  );
}

// Two different actions stay 16 dp apart (rulebook §9.1).
const styles = StyleSheet.create({
  pair: { flexDirection: 'row', gap: space.lg },
  stacked: { gap: space.lg },
  half: { flex: 1 },
  fill: { flex: 1 },
  stateTap: { gap: space.sm },
  lists: { gap: space.lg },
  list: { gap: space.sm },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: sizes.touch,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  // A Delivered row holds its 56 dp Undo: a little room above and below it.
  givenRow: { paddingVertical: space.xs },
  notDelivered: { gap: space.sm },
  okRow: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
});
