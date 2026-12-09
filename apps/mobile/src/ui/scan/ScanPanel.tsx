import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, AppState, Linking, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useCameraPermissions } from 'expo-camera';
import * as Location from 'expo-location';
import type { CylinderMakerRef } from '@smartfleet/shared-types';
import { errorAction, isNetworkError, toApiError, toUserMessage } from '../../api/errors';
import { newRequestId } from '../../api/ids';
import { useOfficeContact } from '../../hooks/useAppConfig';
import { ltr } from '../bidi';
import { Button } from '../Button';
import { confirm } from '../ConfirmSheet';
import { Field } from '../Field';
import { Icon, type IconName } from '../Icon';
import { Text } from '../Text';
import { colors, layout, radius, sizes, space, toneSurfaces, type IconTone, type TextTone } from '../tokens';
import { PickMakerSheet } from './PickMakerSheet';
import { QrReader } from './QrReader';
import {
  createScanLoop,
  pendingReads,
  type CameraHold,
  type PendingScan,
  type ScanEntryMethod,
  type ScanLoop,
  type ScanLoopState,
  type ScanReturnState,
} from './scanReducer';
import { playScanFeedback, useCompleteBuzz, useScanFeedback } from './useScanFeedback';
import { cameraHeightFor } from './cameraHeight';

export { cameraHeightFor };

/**
 * The scanning steps (UX_MOBILE §7.1): the driver's Load, Deliver and Take back, the shop's Receive, and
 * the refill run's pick-up and fill. The driver's Unload is the shop's Receive scan, so it has no panel.
 */
export type ScanStep = 'LOAD' | 'HANDOVER' | 'TAKE_BACK' | 'RECEIVE' | 'REFILL_PICKUP' | 'REFILL_FILL';

/** What the server did with a read: a new move, or one it already had. */
export type ScanOutcome = 'recorded' | 'already';

/** The server's answer as the strip shows it: "AG-C0042 · 11.8 kg loaded", "Already scanned · AG-C0042". */
export interface ScanAnswer {
  outcome: ScanOutcome;
  /** "AG-C0042" (the QR value for a cylinder without a number). Without it the strip says the verb alone. */
  shortCode?: string | null;
  /** "11.8 kg". */
  sizeLabel?: string | null;
  /** The strip's own words, when the screen has them ("AG-C0011 · 11.8 kg received · Kashif's van"). */
  text?: string;
}

/** `onScan` resolves with an outcome alone or with the cylinder it was. */
export type ScanReply = ScanOutcome | ScanAnswer;

/** One read sent to the server. Every resend of a read keeps its `scanId`. */
export interface ScanRead {
  scanId: string;
  code: string;
  entryMethod: ScanEntryMethod;
  /** Take back only: the state tapped when the read was made. */
  returnState?: ScanReturnState;
  /** b1208 (change 8): the maker picked on "Which maker?", sent with the read (`makerId`). */
  makerId?: string;
  /**
   * b1208 (U-12.3): what the step meant the read for when it was made (`readMode.intent`, the Deliver step's undo
   * mode), kept on a resend. Absent: the step's own action.
   */
  intent?: string;
  lat?: number;
  lng?: number;
}

/** b1208: a refused read, for the screen's `refusalAction`. */
export interface ScanRefusal {
  /** The refusal's code (`SCAN_GIVEN_THIS_VISIT`…). */
  code: string;
  /** The read as it was sent: its own code, entry method, state and maker. */
  read: ScanRead;
  error: unknown;
}

/**
 * b1208 (visit §2.6): an action in the red strip for one refusal, where "Call office" sits for others (the take
 * back's R14 "Undo"). Its answer then shows in the strip.
 */
export interface RefusalAction {
  label: string;
  icon?: IconName;
  /** Runs it: resolves with the answer the strip shows, rejects with the error it shows. */
  run: () => Promise<ScanReply>;
  /**
   * b1208 review (MOB-1): running it may take the screen to another step, which removes this panel and the reads it
   * hasn't saved yet (the take back's Undo of the last one given). With any, the panel asks first (rule 7).
   */
  leavesStep?: boolean;
  testID?: string;
}

/**
 * b1208 (U-12.3): while set, the next reads are for something else than the step's action (the Deliver step's
 * undo mode). The strip shows `hint` until the next answer; each read made meanwhile carries `intent`, so the
 * screen sends it as that action; the typed field's button says `sendLabel`.
 */
export interface ScanReadMode {
  intent: string;
  /** "Scan AG-C0042 to put it back on the van." */
  hint: string;
  /** "Undo". */
  sendLabel: string;
  /** The hint strip's icon (the step's `scan` by default). */
  icon?: IconName;
}

/**
 * The strip's answer from a shared-types `ScanResult` (and the store's and refill's, which extend it).
 * `text` replaces the strip's words.
 */
export function answerFromResult(
  result: { result: 'RECORDED' | 'ALREADY_RECORDED'; cylinder: { code: string; shortCode: string | null; size: { label: string } } },
  text?: string,
): ScanAnswer {
  return {
    outcome: result.result === 'RECORDED' ? 'recorded' : 'already',
    shortCode: result.cylinder.shortCode ?? result.cylinder.code,
    sizeLabel: result.cylinder.size.label,
    text,
  };
}

export interface ScanPanelProps {
  step: ScanStep;
  /** Sends one read. Resolves with what the server did; rejects with the error (an ApiError). */
  onScan: (read: ScanRead) => Promise<ScanReply>;
  /**
   * False while the screen is hidden or a sheet is open: the camera stops. It also stops while the app
   * is in the background.
   */
  active?: boolean;
  /**
   * The step's count is reached: the long buzz when it turns true after a scan, and the camera stops
   * (driver spec R-SP). `undefined` while the count isn't known, so a step that loads complete never
   * buzzes. Take back never passes it: more can come back than expected.
   */
  complete?: boolean;
  /** Take back: the tapped state, sent with each read and named in its strip ("AG-C0012 · Part-filled"). */
  returnState?: ScanReturnState;
  /** "Type number" (`features.typedCylinderNumber`). */
  allowTyped?: boolean;
  /**
   * Take back (review23 ux-03): the result strip and "Not saved" come first, right under the state tap
   * above the panel, then `beforeCamera` (the step's count), then a shorter camera. The strip names the
   * state tapped ("AG-C0031 · Full"), so a wrong tap is caught at once; under the camera it fell below
   * the footer on a 360×640 phone.
   */
  resultFirst?: boolean;
  /** What sits between the result strip and the camera while `resultFirst`: take back's CountBar. */
  beforeCamera?: ReactNode;
  /** The details under the strip and "Not saved", above "Type number": SizeLines, the take-back lists. */
  children?: ReactNode;
  /** b1208: an action in the red strip for a refusal (the take-back's R14 "Undo"); null for none. */
  refusalAction?: (refusal: ScanRefusal) => RefusalAction | null;
  /** b1208 (U-12.3): a different use of the next reads, set by the screen (the Deliver step's undo mode). */
  readMode?: ScanReadMode | null;
  /**
   * b1208 review (MOB-1): the reads not saved yet ("Not saved", waiting, being sent), each time their number changes,
   * and 0 when the panel goes. A screen that changes step under the panel asks first while it isn't 0.
   */
  onPendingChange?: (pending: number) => void;
  /**
   * b1208 review (MOB-2): the camera's hold, shared by the panels of one screen's steps (the visit's Deliver and Take
   * back), so the next step's camera ignores the label still in view. The panel's own by default.
   */
  cameraHold?: CameraHold;
  testID?: string;
}

/** A position older than this isn't attached to a scan. */
const FIX_MAX_AGE_MS = 5 * 60_000;
/** b1208 (cylinders §7.1): a typed serial, "S.NO: FAS 240225" included (was 16 for the old number). */
const TYPED_MAX_LENGTH = 40;

type StripKind = 'idle' | 'checking' | 'recorded' | 'already' | 'refused';

interface StripLook {
  background: string;
  text: TextTone;
  icon: IconName;
  iconTone: IconTone;
}

/** Solid strips with white text for the results read in sunlight (rulebook §9.3). */
const STRIP_LOOKS: Record<StripKind, StripLook> = {
  idle: { background: colors.surface, text: 'default', icon: 'scan', iconTone: 'brand' },
  checking: { background: colors.surface, text: 'default', icon: 'scan', iconTone: 'brand' },
  recorded: { background: colors.scanOk, text: 'onBrand', icon: 'ok', iconTone: 'onBrand' },
  already: { background: colors.neutralSoft, text: 'default', icon: 'info', iconTone: 'neutral' },
  refused: { background: colors.scanError, text: 'onBrand', icon: 'error', iconTone: 'onBrand' },
};

/** True while the app is in the foreground. */
function useAppActive(): boolean {
  const [activeNow, setActiveNow] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => setActiveNow(status === 'active'));
    return () => subscription.remove();
  }, []);
  return activeNow;
}

/** No answer (no signal, or our server down): the read waits on the "Not saved" list. */
function failureOf(error: unknown): { kind: 'notSent' } | { kind: 'refused'; code: string } {
  const apiError = toApiError(error);
  return apiError.retryable ? { kind: 'notSent' } : { kind: 'refused', code: String(apiError.code) };
}

function outcomeOf(reply: ScanReply): ScanOutcome {
  return typeof reply === 'string' ? reply : reply.outcome;
}

/** The read as the screen gets it (`onScan`), from the loop's read: the maker and the intent only when set. */
function readOf(scan: PendingScan): ScanRead {
  return {
    scanId: scan.scanId,
    code: scan.code,
    entryMethod: scan.entryMethod,
    returnState: scan.returnState,
    ...(scan.makerId ? { makerId: scan.makerId } : {}),
    ...(scan.intent ? { intent: scan.intent } : {}),
    lat: scan.lat,
    lng: scan.lng,
  };
}

/** The makers a CYLINDER_PICK_MAKER refusal names, and its serial; null when it names none to pick from. */
function pickMakerOf(error: unknown, code: string): { serial: string; makers: CylinderMakerRef[] } | null {
  const details = toApiError(error).details;
  const makers = (Array.isArray(details.makers) ? details.makers : []).filter(
    (maker): maker is CylinderMakerRef =>
      typeof maker === 'object' &&
      maker !== null &&
      typeof (maker as CylinderMakerRef).id === 'string' &&
      typeof (maker as CylinderMakerRef).name === 'string' &&
      typeof (maker as CylinderMakerRef).shortName === 'string',
  );
  if (makers.length === 0) return null;
  return { serial: typeof details.serial === 'string' && details.serial ? details.serial : code, makers };
}

/** The strip's answer while a refusal action runs or after it, until the loop's next answer. */
type ActionOutcome =
  | { seq: number; status: 'running'; action: RefusalAction }
  | { seq: number; status: 'done'; reply: ScanReply }
  | { seq: number; status: 'failed'; error: unknown; action: RefusalAction };

/**
 * b1208 review (MOB-1): rule 7's question before reads not saved yet are lost (leaving the screen, or a step change
 * that removes the panel): "1 scan not saved · Leave now and it's lost." True to leave, false to stay and retry.
 */
export async function askLeaveUnsaved(count: number, t: TFunction): Promise<boolean> {
  const { confirmed } = await confirm({
    title: t('scan.unsaved.title', { count }),
    body: t('scan.unsaved.body', { count }),
    confirmLabel: t('scan.unsaved.leave'),
    confirmTone: 'danger',
    cancelLabel: t('scan.unsaved.stay'),
  });
  return confirmed;
}

/**
 * One loop per panel: made once, fed the latest `onScan` through a ref, stopped when the panel goes. b1208 review
 * (MOB-2): it holds the label in view in the screen's `cameraHold` when one is given.
 */
function useScanLoop(
  onScan: (read: ScanRead) => Promise<ScanReply>,
  cameraHold: CameraHold | undefined,
): [ScanLoop<ScanReply>, ScanLoopState<ScanReply>] {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const loopRef = useRef<ScanLoop<ScanReply> | null>(null);
  if (loopRef.current === null) {
    loopRef.current = createScanLoop<ScanReply>({
      // b1208: a resend keeps the read's maker and intent (they are on the read itself).
      send: (scan: PendingScan) => onScanRef.current(readOf(scan)),
      outcomeOf,
      failureOf,
      newScanId: newRequestId,
      hold: cameraHold,
    });
  }
  const loop = loopRef.current;
  useEffect(() => {
    loop.resume();
    return () => loop.dispose();
  }, [loop]);
  const state = useSyncExternalStore(loop.subscribe, loop.getState, loop.getState);
  return [loop, state];
}

/**
 * The camera of a step screen (driver spec §1.2–§1.3, R-SP; UX_MOBILE §7.1). The screen gives it one
 * fixed step and owns the title, the count, the state tap and the footer; the panel is the camera, its
 * result strip, "Not saved", the screen's details and "Type number", in that order. Take back
 * (`resultFirst`) puts the strip and "Not saved" first, then the count, then a shorter camera.
 *
 * - QR labels only, in a continuous loop (scanReducer.ts): the same label is ignored for 2.5 seconds,
 *   one request is in flight at a time, every read has its own scan id, and the camera re-arms 600 ms
 *   after an answer and 1.2 seconds after a refusal. The screen stays awake while it runs.
 * - Every result shows in the 56 dp strip under the camera, never in a pop-up, with a buzz: recorded
 *   (solid green, naming the cylinder), already recorded (grey), refused (solid red, the mapped
 *   `errors.<CODE>` text and "Call office" when that is the fix; it stays until the next answer). While
 *   a read is checked the strip says so in place, and the camera has a 4 dp frame in the result's colour.
 * - A read with no answer goes to one amber "Not saved: 2" row with one Retry, which resends them all
 *   with their first scan ids. Leaving the screen with any asks first (rule 7).
 * - When the step's count is reached the camera stops; "Type number" stays for a label the camera
 *   can't read, and opens on its own when the camera is blocked.
 * - b1208 (cylinders §7.1): "Type serial" types the stamped serial (S.NO) on the number pad, with an ABC / 123
 *   toggle for letters ("FAS 240225"); old numbers still work. A read refused CYLINDER_PICK_MAKER pauses the camera
 *   and opens "Which maker?": a tap reads the same code again with the maker (a deliberate read, with the same
 *   entry method, state and intent); "Not now" leaves the red strip.
 * - b1208 (visit §2.6, U-12.3): `refusalAction` puts the screen's action in a refusal's strip (the take back's R14
 *   "Undo"); `readMode` gives the next reads another use (the Deliver step's undo mode) and the strip its hint.
 * - b1208 review (MOB-1): the reads not saved yet count those being sent too; the panel reports them
 *   (`onPendingChange`), so a screen asks before a step change removes them, and asks itself before an action that
 *   leaves the step (`leavesStep`).
 * - b1208 review (MOB-2, MOB-X1): the label held in view stays held across the camera's stops: "Which maker?" closed
 *   (a pick or "Not now") holds the label it was about, so the camera that comes back ignores it until it leaves the
 *   view, and asks nothing again. The visit's steps share the hold (`cameraHold`).
 */
export function ScanPanel({
  step,
  onScan,
  active = true,
  complete,
  returnState,
  allowTyped = false,
  resultFirst = false,
  beforeCamera,
  children,
  refusalAction,
  readMode = null,
  onPendingChange,
  cameraHold,
  testID,
}: ScanPanelProps) {
  const { t } = useTranslation();
  const office = useOfficeContact();
  const navigation = useNavigation();
  const { height } = useWindowDimensions();
  const appActive = useAppActive();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [typedOpen, setTypedOpen] = useState(false);
  const [typed, setTyped] = useState('');
  // b1208: the typed field's keyboard: the number pad, or letters (ABC) for serials with letters.
  const [typedLetters, setTypedLetters] = useState(false);
  const typedScanId = useRef<string | null>(null);
  const [loop, state] = useScanLoop(onScan, cameraHold);
  // Reads not saved yet: "Not saved", waiting, and the one being sent (b1208 review MOB-1). Leaving loses them.
  const pending = pendingReads(state);
  // The loop's latest answer, for a refusal action started after a question.
  const seqRef = useRef(state.seq);
  seqRef.current = state.seq;
  // b1208: "Which maker?" for the refusal of that loop answer (its `seq`).
  const [pick, setPick] = useState<{ seq: number; scan: PendingScan; serial: string; makers: CylinderMakerRef[] } | null>(null);
  const pickSeen = useRef(state.seq);
  // b1208: a refusal action running or done, shown in the strip until the loop's next answer.
  const [actionOutcome, setActionOutcome] = useState<ActionOutcome | null>(null);

  const fix = useRef<{ lat: number; lng: number } | null>(null);
  const mounted = useRef(true);
  const returnStateRef = useRef(returnState);
  returnStateRef.current = returnState;
  const intentRef = useRef(readMode?.intent);
  intentRef.current = readMode?.intent;
  // The loop answer the read mode started at: its hint shows until the next answer.
  const modeKey = readMode ? `${readMode.intent}\n${readMode.hint}` : null;
  const modeStart = useRef<{ key: string; seq: number } | null>(null);
  if (modeKey === null) modeStart.current = null;
  else if (modeStart.current?.key !== modeKey) modeStart.current = { key: modeKey, seq: state.seq };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useCompleteBuzz(complete);

  /** Keeps the phone's last known position ready for the next scan, without ever waiting for it. */
  const refreshFix = useCallback(() => {
    void (async () => {
      try {
        const granted = await Location.getForegroundPermissionsAsync();
        if (granted.status !== 'granted') return;
        const position = await Location.getLastKnownPositionAsync({ maxAge: FIX_MAX_AGE_MS });
        if (position && mounted.current) {
          fix.current = { lat: position.coords.latitude, lng: position.coords.longitude };
        }
      } catch {
        // Best effort only: a scan never needs a position.
      }
    })();
  }, []);

  useEffect(() => {
    refreshFix();
  }, [refreshFix, state.seq]);

  const onRead = useCallback(
    (text: string) => {
      loop.read(text, {
        entryMethod: 'QR',
        returnState: returnStateRef.current,
        intent: intentRef.current,
        ...(fix.current ?? {}),
      });
    },
    [loop],
  );
  const onCameraFailed = useCallback(() => setCameraFailed(true), []);

  const sendTyped = () => {
    const code = typed.trim();
    if (!code) return;
    typedScanId.current = loop.read(code, {
      entryMethod: 'TYPED',
      returnState: returnStateRef.current,
      intent: intentRef.current,
      ...(fix.current ?? {}),
    });
  };

  // A typed number clears once it is answered or waits on "Not saved"; an unknown number stays, to fix it, and so
  // does a serial two makers share (b1208), so "Not now" leaves it to send again.
  useEffect(() => {
    const id = typedScanId.current;
    if (!id) return;
    const last = state.last;
    if (last && last.scan.scanId === id) {
      typedScanId.current = null;
      if (!(last.kind === 'refused' && (last.code === 'SCAN_CYLINDER_UNKNOWN' || last.code === 'CYLINDER_PICK_MAKER'))) setTyped('');
    } else if (state.unsaved.some((scan) => scan.scanId === id) && state.inFlight?.scanId !== id) {
      typedScanId.current = null;
      setTyped('');
    }
  }, [state]);

  // b1208 (cylinders §7.1): a read refused CYLINDER_PICK_MAKER opens "Which maker?" once, with the refusal's makers.
  useEffect(() => {
    if (pickSeen.current === state.seq) return;
    pickSeen.current = state.seq;
    const last = state.last;
    if (!last || last.kind !== 'refused' || last.code !== 'CYLINDER_PICK_MAKER') return;
    const question = pickMakerOf(last.error, last.scan.code);
    if (question) setPick({ seq: state.seq, scan: last.scan, ...question });
  }, [state.seq, state.last]);

  /**
   * b1208 review (MOB-2, MOB-X1): the sheet closed with the cylinder likely still in front of the camera. Its label (the
   * QR text, or for a typed read the serial the refusal names, which the QR holds) is held, so the camera that comes
   * back ignores it until it leaves the view: no new read without the maker, and no second "Which maker?".
   */
  const holdAsked = (asked: { scan: PendingScan; serial: string }) => {
    loop.hold(asked.scan.entryMethod === 'QR' ? asked.scan.code : asked.serial);
  };

  /** A maker tapped: the same code again, the same way, with the maker: a deliberate read. */
  const pickMaker = (maker: CylinderMakerRef) => {
    const asked = pick;
    setPick(null);
    if (!asked) return;
    const id = loop.read(asked.scan.code, {
      entryMethod: asked.scan.entryMethod,
      returnState: asked.scan.returnState,
      intent: asked.scan.intent,
      makerId: maker.id,
      deliberate: true,
      ...(fix.current ?? {}),
    });
    holdAsked(asked);
    // A typed serial clears once this read is answered.
    if (id && asked.scan.entryMethod === 'TYPED') typedScanId.current = id;
  };

  /** "Not now", Back or "Call office": the red strip stays, and the label in view is held (MOB-X1). */
  const closePick = () => {
    const asked = pick;
    setPick(null);
    if (asked) holdAsked(asked);
  };

  /** Runs a refusal's action: the strip shows it running, then its answer or its error. */
  const startAction = (action: RefusalAction) => {
    const seq = seqRef.current;
    setActionOutcome({ seq, status: 'running', action });
    action.run().then(
      (reply) => {
        if (!mounted.current) return;
        setActionOutcome({ seq, status: 'done', reply });
        playScanFeedback(outcomeOf(reply));
      },
      (error: unknown) => {
        if (!mounted.current) return;
        setActionOutcome({ seq, status: 'failed', error, action });
        playScanFeedback('refused');
      },
    );
  };

  /**
   * b1208 review (MOB-1): an action that may take the screen to another step (`leavesStep`) asks first while reads
   * aren't saved, as leaving the screen does; "Stay and retry" leaves the refusal and its action in the strip.
   */
  const runAction = (action: RefusalAction) => {
    if (!action.leavesStep || pending === 0) {
      startAction(action);
      return;
    }
    setAsking(true);
    void askLeaveUnsaved(pending, t).then((leave) => {
      if (!mounted.current) return;
      setAsking(false);
      if (leave) startAction(action);
    });
  };

  // The count is reached: an open typed field folds back to "Type number" (still there for a label the
  // camera can't read), so a complete step shows its tick, not an empty field and an idle send button.
  const wasComplete = useRef(complete === true);
  useEffect(() => {
    if (complete === true && !wasComplete.current) {
      setTypedOpen(false);
      setTyped('');
    }
    wasComplete.current = complete === true;
  }, [complete]);

  // Leaving with reads that aren't saved yet asks first (rule 7): they would be lost. b1208 review (MOB-1): the read
  // being sent counts too: its answer is dropped once the panel has gone.
  useEffect(() => {
    if (pending === 0) return;
    return navigation.addListener('beforeRemove', (event) => {
      event.preventDefault();
      setAsking(true);
      void askLeaveUnsaved(pending, t).then((leave) => {
        if (mounted.current) setAsking(false);
        if (leave) navigation.dispatch(event.data.action);
      });
    });
  }, [pending, navigation, t]);

  // b1208 review (MOB-1): the screen learns how many reads aren't saved yet, and 0 when the panel goes (a step change).
  const onPendingChangeRef = useRef(onPendingChange);
  onPendingChangeRef.current = onPendingChange;
  useEffect(() => {
    onPendingChangeRef.current?.(pending);
  }, [pending]);
  useEffect(
    () => () => {
      onPendingChangeRef.current?.(0);
    },
    [],
  );

  /** An answer's words: its own text, else "AG-C0042 · 11.8 kg loaded", "AG-C0012 · Part-filled", "Already scanned". */
  const answerWords = (reply: ScanReply, outcome: ScanOutcome, scanned?: PendingScan): string => {
    const answer: ScanAnswer = typeof reply === 'string' ? { outcome: reply } : reply;
    const shortCode = answer.shortCode ? ltr(answer.shortCode) : null;
    if (answer.text) return answer.text;
    if (outcome === 'already') {
      if (step === 'RECEIVE') return t('scan.step.RECEIVE.already');
      return shortCode ? t('scan.alreadyCode', { shortCode }) : t('scan.already');
    }
    if (shortCode && step === 'TAKE_BACK' && scanned?.returnState) {
      return t('scan.recordedState', { shortCode, state: t(`scan.state.${scanned.returnState}`) });
    }
    if (shortCode && answer.sizeLabel) return t('scan.recorded', { shortCode, size: answer.sizeLabel, verb: t(`scan.verb.${step}`) });
    return t(`scan.step.${step}.recorded`);
  };

  // The strip: the read being checked (or a refusal's action running), else that action's answer, else the read
  // mode's hint (b1208), else the server's last answer, else the step's hint.
  let kind: StripKind;
  let stripText: string;
  let stripIcon: IconName | null = null;
  let callOffice = false;
  let action: RefusalAction | null = null;
  const last = state.last;
  const outcome = actionOutcome && actionOutcome.seq === state.seq ? actionOutcome : null;
  const modeHint = readMode && modeStart.current && modeStart.current.seq === state.seq ? readMode : null;
  if (state.inFlight || outcome?.status === 'running') {
    kind = 'checking';
    stripText = t('scan.checking');
  } else if (outcome?.status === 'done') {
    kind = outcomeOf(outcome.reply);
    stripText = answerWords(outcome.reply, kind);
  } else if (outcome?.status === 'failed') {
    kind = 'refused';
    if (isNetworkError(outcome.error)) {
      // No answer: the same button sends it again.
      stripText = t('common.notSent');
      action = outcome.action;
    } else {
      stripText = toUserMessage(outcome.error, t);
      callOffice = errorAction(outcome.error) === 'CALL_OFFICE';
    }
  } else if (modeHint) {
    kind = 'idle';
    stripText = modeHint.hint;
    stripIcon = modeHint.icon ?? null;
  } else if (!last) {
    kind = 'idle';
    stripText = t(`scan.step.${step}.hint`);
  } else if (last.kind === 'refused') {
    kind = 'refused';
    stripText = toUserMessage(last.error, t);
    action = refusalAction ? refusalAction({ code: last.code, read: readOf(last.scan), error: last.error }) : null;
    callOffice = !action && errorAction(last.error) === 'CALL_OFFICE';
  } else {
    kind = last.kind;
    stripText = answerWords(last.reply, last.kind, last.scan);
  }
  useScanFeedback(state, stripText);

  const allowed = permission?.granted === true;
  const blocked = permission !== null && !allowed && !permission.canAskAgain;
  const cameraOn = allowed && active && appActive && !cameraFailed && !asking && complete !== true && pick === null;
  // b1208 review (MOB-2, MOB-X1): the loop knows when the camera stops and starts again, so the label held in view
  // stays held across the stop ("Which maker?", a question, a sheet) until it leaves the view.
  useEffect(() => {
    loop.camera(cameraOn);
  }, [loop, cameraOn]);
  const cameraHeight = cameraHeightFor(height, resultFirst);
  const look = STRIP_LOOKS[kind];
  const problem = kind === 'refused';
  const frameTone = kind === 'recorded' ? 'ok' : kind === 'refused' ? 'error' : null;
  // The hint shows once the camera may run (also while a sheet pauses it, so nothing jumps); before the
  // permission is known, or when the camera failed, the camera block alone speaks. A result always shows, and so
  // does a read mode's hint (b1208: "Type serial" is the other way to read).
  const showStrip = kind !== 'idle' || (allowed && !cameraFailed) || typedOpen || modeHint !== null;
  const retrying = state.retrying.length > 0 || state.unsaved.some((scan) => scan.scanId === state.inFlight?.scanId);

  const camera =
    complete === true ? null : permission && !allowed ? (
      <View style={[styles.permission, { minHeight: cameraHeight }]}>
        <Icon name="scan" size={48} tone="brand" />
        <Text align="center">{permission.canAskAgain ? t('scan.camera.why') : t('scan.camera.blocked')}</Text>
        {permission.canAskAgain ? (
          <Button
            label={t('scan.camera.allow')}
            icon="scan"
            onPress={() => void requestPermission()}
            fullWidth={false}
            style={styles.centred}
          />
        ) : (
          <Button
            label={t('scan.camera.openSettings')}
            variant="secondary"
            onPress={() => void Linking.openSettings().catch(() => undefined)}
            fullWidth={false}
            style={styles.centred}
          />
        )}
        {blocked && allowTyped && !typedOpen ? (
          <Button
            label={t('scan.typed.instead')}
            icon="keyboard"
            variant="ghost"
            onPress={() => setTypedOpen(true)}
            fullWidth={false}
            style={styles.centred}
            testID={testID ? `${testID}.typeInstead` : undefined}
          />
        ) : null}
      </View>
    ) : (
      // b1208: the camera block is QrReader (taken out unchanged, for the shop's Add cylinders).
      <QrReader
        active={cameraOn}
        onRead={onRead}
        frameTone={frameTone}
        height={cameraHeight}
        failed={cameraFailed}
        onFailed={onCameraFailed}
        starting={!allowed}
        torch={torch}
        onTorchChange={setTorch}
      />
    );

  const strip = showStrip ? (
    <View
      testID={testID ? `${testID}.strip` : undefined}
      accessibilityRole={problem ? 'alert' : undefined}
      accessibilityLiveRegion={problem ? 'assertive' : 'polite'}
      style={[styles.strip, { backgroundColor: look.background }, kind === 'idle' || kind === 'checking' ? styles.stripIdle : null]}
    >
      <View style={styles.stripWords}>
        {kind === 'checking' ? (
          <ActivityIndicator color={colors.brand} style={styles.stripSpinner} />
        ) : (
          <Icon name={stripIcon ?? look.icon} size={32} tone={look.iconTone} />
        )}
        <Text variant="bodyStrong" tone={look.text} numberOfLines={2} style={styles.stripText}>
          {stripText}
        </Text>
      </View>
      {kind === 'refused' && action ? (
        <Button
          label={action.label}
          onPress={() => runAction(action as RefusalAction)}
          icon={action.icon}
          variant="inverse"
          fullWidth={false}
          testID={action.testID ?? (testID ? `${testID}.stripAction` : undefined)}
        />
      ) : kind === 'refused' && callOffice && office.phone ? (
        <Button
          label={t('common.actions.callOffice')}
          onPress={office.call}
          icon="call"
          variant="inverse"
          fullWidth={false}
        />
      ) : null}
    </View>
  ) : null;

  const unsaved =
    state.unsaved.length > 0 ? (
      <View
        testID={testID ? `${testID}.unsaved` : undefined}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.strip, styles.unsaved]}
      >
        <View style={styles.stripWords}>
          <Icon name="offline" size={32} tone={toneSurfaces.warning.icon} />
          <Text variant="bodyStrong" tone="warning" style={styles.stripText}>
            {t('scan.notSaved', { count: state.unsaved.length })}
          </Text>
        </View>
        <Button
          label={t('scan.retry')}
          loading={retrying}
          onPress={() => loop.retry()}
          variant="secondary"
          fullWidth={false}
          testID={testID ? `${testID}.retry` : undefined}
        />
      </View>
    ) : null;

  return (
    <View testID={testID} style={styles.panel}>
      {resultFirst ? (
        // Take back: the answer right under the state tap, then the count, then the (shorter) camera.
        <>
          {strip}
          {unsaved}
          {beforeCamera}
          {camera}
        </>
      ) : (
        <>
          {camera}
          {strip}
          {unsaved}
        </>
      )}

      {children}

      {allowTyped ? (
        typedOpen ? (
          <View style={styles.typed}>
            {/* b1208 (cylinders §7.1): the serial on the number pad; ABC / 123 switches to letters and back. */}
            <Field
              label={t('scan.typed.label')}
              value={typed}
              onChangeText={setTyped}
              placeholder={t('scan.typed.placeholder')}
              keyboardType={typedLetters ? 'default' : 'number-pad'}
              autoCapitalize="characters"
              autoComplete="off"
              autoFocus
              maxLength={TYPED_MAX_LENGTH}
              returnKeyType="send"
              onSubmitEditing={sendTyped}
              rightAction={{
                label: typedLetters ? t('scan.typed.digits') : t('scan.typed.letters'),
                accessibilityLabel: typedLetters ? t('scan.typed.digitsA11y') : t('scan.typed.lettersA11y'),
                onPress: () => setTypedLetters((letters) => !letters),
              }}
              testID={testID ? `${testID}.typedField` : undefined}
            />
            <Button
              label={readMode?.sendLabel ?? t(`scan.typed.send.${step}`)}
              onPress={sendTyped}
              disabled={!typed.trim()}
              testID={testID ? `${testID}.typedSend` : undefined}
            />
          </View>
        ) : blocked && complete !== true ? null : (
          <Button
            label={t('scan.typed.open')}
            icon="keyboard"
            variant="ghost"
            onPress={() => setTypedOpen(true)}
            fullWidth={false}
            testID={testID ? `${testID}.typeNumber` : undefined}
          />
        )
      ) : null}

      {/* b1208 (cylinders §7.1): "Which maker?" for a serial two makers share; the camera waits meanwhile. */}
      <PickMakerSheet
        visible={pick !== null}
        serial={pick?.serial ?? ''}
        makers={pick?.makers ?? []}
        onPick={pickMaker}
        onClose={closePick}
        testID={testID ? `${testID}.pickMaker` : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: space.md },
  permission: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    padding: layout.cardPadding,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  centred: { alignSelf: 'center' },
  // The button drops under the words when they wrap.
  strip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: space.sm,
    rowGap: space.sm,
    minHeight: sizes.touch,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  stripIdle: { borderWidth: 1, borderColor: colors.border },
  unsaved: { backgroundColor: colors.warningSoft },
  stripWords: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexGrow: 1, flexShrink: 1, flexBasis: 180 },
  stripSpinner: { width: 32, height: 32 },
  stripText: { flex: 1 },
  typed: { gap: space.sm },
});
