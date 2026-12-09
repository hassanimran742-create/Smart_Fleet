import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Linking, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useCameraPermissions } from 'expo-camera';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CylinderHistoryDto, CylinderMakerDto, StampedCylinderDto } from '@smartfleet/shared-types';
import { formatTestMonth } from '@smartfleet/shared-utils';
import { ApiError, isNetworkError, toApiError, toUserMessage } from '../../../api/errors';
import { useOfficeContact } from '../../../hooks/useAppConfig';
import {
  ActionLine,
  Button,
  Card,
  colors,
  confirm,
  Icon,
  ListRow,
  MonthPickerSheet,
  PickerSheet,
  radius,
  Screen,
  Skeleton,
  space,
  Text,
  useToast,
  type IconName,
  type TextTone,
} from '../../../ui';
import { playScanFeedback, QrReader, type QrFrameTone } from '../../../ui/scan';
import { fetchCylinderHistory, registerCylinders, updateCylinderStamps } from '../shared/api';
import { sizeLabelFromWeight } from '../shared/format';
import { shopKeys } from '../shared/keys';
import { isLeavingByHand } from '../shared/leaving';
import { useShopNavigation, useShopRoute } from '../shared/navigation';
import { useCylinderMakers, useCylinderTypes } from '../shared/queries';
import {
  addCylindersReducer,
  addedRowText,
  cardProblems,
  fixValuesOfHistory,
  fixValuesOfRow,
  initialAddState,
  needsLeaveConfirm,
  registerBodyOf,
  stampsBodyOf,
  stripText,
  type AddCard,
  type AddedRow,
  type AddStrip,
  type Batch,
  type FixValues,
} from './addCylindersModel';
import { CylinderFixSheet, type FixTarget } from './CylinderFixSheet';
import { fieldWords, SerialField, TareField } from './parts';

/** The same QR in view is read once; it counts again only after it has been out of view this long. */
const REREAD_MS = 2_500;
/** Lets one sheet slide away before the next opens (never a sheet on a sheet). */
const SHEET_CLOSE_MS = 200;

type SheetName = 'cardMonth' | 'fix' | 'fixMonth' | 'fixMakers' | null;

interface FixState {
  target: FixTarget;
  /** Null while the cylinder's own stamps load (the strip's Fix reads its history). */
  values: FixValues | null;
  /** The label to read the history by, for the strip's Fix. */
  historyCode: string | null;
  /** When the sheet opened: only stamps read since then prefill it. */
  openedAt: number;
}

/** True while the app is in the foreground (the camera stops in the background). */
function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => setActive(status === 'active'));
    return () => subscription.remove();
  }, []);
  return active;
}

interface StripLook {
  background: string;
  text: TextTone;
  icon: IconName;
  iconTone: 'brand' | 'onBrand' | 'neutral';
}

/** The scanner strip's looks (rulebook §9.2), from the existing tokens. */
const STRIP_LOOKS: Record<AddStrip['kind'], StripLook> = {
  idle: { background: colors.surface, text: 'default', icon: 'scan', iconTone: 'brand' },
  added: { background: colors.scanOk, text: 'onBrand', icon: 'ok', iconTone: 'onBrand' },
  stampsAdded: { background: colors.scanOk, text: 'onBrand', icon: 'ok', iconTone: 'onBrand' },
  already: { background: colors.neutralSoft, text: 'default', icon: 'info', iconTone: 'neutral' },
  notSerial: { background: colors.scanError, text: 'onBrand', icon: 'error', iconTone: 'onBrand' },
  otherShop: { background: colors.scanError, text: 'onBrand', icon: 'error', iconTone: 'onBrand' },
  refused: { background: colors.scanError, text: 'onBrand', icon: 'error', iconTone: 'onBrand' },
};

function frameToneOf(strip: AddStrip): QrFrameTone | null {
  if (strip.kind === 'added' || strip.kind === 'stampsAdded') return 'ok';
  if (strip.kind === 'notSerial' || strip.kind === 'otherShop' || strip.kind === 'refused') return 'error';
  return null;
}

/**
 * b1208 (change 8, cylinders.md §6.3) S22b Add cylinders · scan. The batch line ("Fast Gas · 11.8 kg · T.D 12.25 ·
 * Full") with Change, the big "Added 3", the camera (`QrReader`), the result strip, the card of the cylinder just
 * read, "Added now" with Fix, and "Type serial" (ABC / 123). Each cylinder: one read, its T.W, Save. The card
 * pauses the camera; Save sends it (`POST /cylinders/register`) and the answer says added, already added (with
 * Fix), another shop's ([Call office]), or an old label of this shop, which turns the card into "Add stamps"
 * (`PATCH /cylinders/:id/stamps`). No answer keeps the card ("Not sent. Tap again."): its retry is answered from
 * the data, never twice. Leaving with a card open asks first. Done goes back to Cylinders with "3 cylinders
 * added". The rules are `addCylindersModel.ts`; no money anywhere.
 */
export function AddCylindersScanScreen() {
  const { t } = useTranslation();
  const navigation = useShopNavigation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const office = useOfficeContact();
  const focused = useIsFocused();
  const appActive = useAppActive();
  const { params } = useShopRoute<'AddCylindersScan'>();
  const batch: Batch = useMemo(
    () => ({ makerId: params.makerId, cylinderTypeId: params.cylinderTypeId, testDate: params.testDate, state: params.state }),
    [params.makerId, params.cylinderTypeId, params.testDate, params.state],
  );
  const makers = useCylinderMakers();
  const types = useCylinderTypes();
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraFailed, setCameraFailed] = useState(false);
  const [state, dispatch] = useReducer(addCylindersReducer, initialAddState);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [fix, setFix] = useState<FixState | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  // The batch's maker as last listed: archived meanwhile, it leaves the list, but the batch line keeps its name
  // (the next Save then answers CYLINDER_MAKER_ARCHIVED with Change; cylinders §10 edge 13).
  const lastMaker = useRef<CylinderMakerDto | null>(null);
  const listedMaker = makers.data?.find((row) => row.id === batch.makerId) ?? null;
  if (listedMaker) lastMaker.current = listedMaker;
  const maker = listedMaker ?? lastMaker.current;
  const makerRef = useRef({ id: batch.makerId, shortName: maker?.shortName ?? '' });
  makerRef.current = { id: batch.makerId, shortName: maker?.shortName ?? '' };
  const sizeType = types.data?.find((type) => type.id === batch.cylinderTypeId);
  const sizeLabel = sizeType ? sizeLabelFromWeight(sizeType.weightKg, t) : null;
  const sizeOptions = useMemo(
    () => (types.data ?? []).map((type) => ({ value: type.id, label: sizeLabelFromWeight(type.weightKg, t) })),
    [types.data, t],
  );

  // The buzz of each outcome (rulebook §9.2): a short one when added, a double one when refused.
  const seen = useRef(state.seq);
  useEffect(() => {
    if (state.seq === seen.current) return;
    seen.current = state.seq;
    if (state.feedback) playScanFeedback(state.feedback);
  }, [state.seq, state.feedback]);

  // A QR still in view after its card closes isn't read again until it has left the view.
  const lastRead = useRef<{ text: string; at: number } | null>(null);
  const openRaw = useRef<string | null>(null);
  useEffect(() => {
    if (state.card?.mode === 'new') openRaw.current = state.card.raw;
    else if (!state.card && openRaw.current) {
      lastRead.current = { text: openRaw.current, at: Date.now() };
      openRaw.current = null;
    }
  }, [state.card]);

  const onRead = useCallback((text: string) => {
    const now = Date.now();
    const last = lastRead.current;
    if (last && last.text === text && now - last.at < REREAD_MS) {
      last.at = now;
      return;
    }
    lastRead.current = { text, at: now };
    dispatch({ type: 'read', text, entryMethod: 'QR', maker: makerRef.current });
  }, []);
  const onCameraFailed = useCallback(() => setCameraFailed(true), []);

  // Leaving with a card open asks first (rule 7): the read would be lost.
  const cardOpen = needsLeaveConfirm(state);
  const released = useRef(false);
  useEffect(() => {
    if (!cardOpen) return;
    released.current = false;
    return navigation.addListener('beforeRemove', (event) => {
      if (released.current || !isLeavingByHand(event.data.action)) return;
      event.preventDefault();
      void confirm({
        title: t('cylinders.scan.leave.title'),
        body: t('cylinders.scan.leave.body'),
        confirmLabel: t('cylinders.scan.leave.leave'),
        confirmTone: 'danger',
        cancelLabel: t('cylinders.scan.leave.stay'),
      }).then(({ confirmed }) => {
        if (!confirmed) return;
        released.current = true;
        navigation.dispatch(event.data.action);
      });
    });
  }, [cardOpen, navigation, t]);

  const save = async () => {
    const current = stateRef.current;
    const card = current.card;
    if (!card || current.saving) return;
    const problems = cardProblems(card);
    if (problems.serial || problems.tare) {
      dispatch({ type: 'invalid', fields: problems });
      return;
    }
    dispatch({ type: 'saveStart' });
    try {
      if (card.mode === 'new') {
        const result = await registerCylinders(registerBodyOf(batch, card));
        const item = result.items[0];
        if (item) dispatch({ type: 'registered', item });
        else dispatch({ type: 'failed', failure: { code: 'UNKNOWN', details: {}, network: false } });
      } else {
        dispatch({ type: 'stamped', item: await updateCylinderStamps(card.cylinderId, stampsBodyOf(batch, card)) });
      }
      void queryClient.invalidateQueries({ queryKey: shopKeys.storeStock });
    } catch (thrown) {
      const error = toApiError(thrown);
      dispatch({ type: 'failed', failure: { code: error.code, details: error.details, network: isNetworkError(error) } });
    }
  };

  const done = () => {
    const count = stateRef.current.added.length;
    void queryClient.invalidateQueries({ queryKey: shopKeys.storeStock });
    if (count > 0) toast.show({ message: t('cylinders.scan.toast', { count }), tone: 'success' });
    navigation.navigate('Cylinders');
  };

  // ---- Sheets: one at a time; the Fix sheet's month and maker list open after it closes ----
  const switchSheet = (next: SheetName) => {
    setSheet(null);
    setTimeout(() => setSheet(next), SHEET_CLOSE_MS);
  };
  const history = useQuery<CylinderHistoryDto, ApiError>({
    queryKey: shopKeys.cylinderHistory(fix?.historyCode ?? ''),
    queryFn: () => fetchCylinderHistory(fix?.historyCode ?? ''),
    enabled: !!fix?.historyCode,
  });
  useEffect(() => {
    const data = history.data;
    const readAt = history.dataUpdatedAt;
    if (!data) return;
    setFix((current) =>
      current && current.historyCode && current.values === null && readAt >= current.openedAt
        ? { ...current, values: fixValuesOfHistory(data), target: { ...current.target, sizeBefore: data.cylinder.size.id } }
        : current,
    );
  }, [history.data, history.dataUpdatedAt]);
  const fixFromStrip = (cylinderId: string, label: string) => {
    setFix({ target: { cylinderId, label, sizeBefore: null }, values: null, historyCode: label, openedAt: Date.now() });
    setSheet('fix');
    // Always the cylinder's stamps as they are now.
    void queryClient.invalidateQueries({ queryKey: shopKeys.cylinderHistory(label) });
  };
  const fixFromRow = (row: AddedRow) => {
    setFix({
      target: { cylinderId: row.id, label: row.label, sizeBefore: row.cylinderTypeId },
      values: fixValuesOfRow(row),
      historyCode: null,
      openedAt: Date.now(),
    });
    setSheet('fix');
  };
  const onFixSaved = (item: StampedCylinderDto) => {
    dispatch({ type: 'fixed', item });
    toast.show({ message: t('cylinders.fix.saved'), tone: 'success' });
    void queryClient.invalidateQueries({ queryKey: shopKeys.storeStock });
    setSheet(null);
    setFix(null);
  };

  // An old label's size, for its card ("Old label AG-C0042 · 15 kg").
  const card = state.card;
  const oldLabel = card?.mode === 'oldLabel' ? card.oldLabel : null;
  const oldHistory = useQuery<CylinderHistoryDto, ApiError>({
    queryKey: shopKeys.cylinderHistory(oldLabel ?? ''),
    queryFn: () => fetchCylinderHistory(oldLabel ?? ''),
    enabled: !!oldLabel,
  });

  const allowed = permission?.granted === true;
  const cameraOn = allowed && focused && appActive && !cameraFailed && sheet === null && !card;
  const failure = state.failure
    ? new ApiError({ status: null, code: state.failure.code, details: state.failure.details, retryable: state.failure.network })
    : null;

  const footer = card ? (
    <>
      <ActionLine error={failure} />
      <Button
        label={card.mode === 'new' ? t('cylinders.scan.save') : t('cylinders.scan.addStamps')}
        onPress={() => void save()}
        size="lg"
        loading={state.saving}
        loadingLabel={t('cylinders.scan.saving')}
        testID="cylinders.save"
      />
    </>
  ) : (
    <Button label={t('cylinders.scan.done')} onPress={done} size="lg" testID="cylinders.done" />
  );

  return (
    <Screen footer={footer}>
      <View style={styles.stack}>
        <View style={styles.batchRow}>
          {maker && sizeLabel ? (
            <Text tone="secondary" style={styles.flex}>
              {t('cylinders.scan.summary', {
                maker: maker.name,
                size: sizeLabel,
                testDate: formatTestMonth(batch.testDate),
                state: t(`cylinders.state.${batch.state}`),
              })}
            </Text>
          ) : (
            <View style={styles.flex}>
              <Skeleton width="80%" />
            </View>
          )}
          <Button
            label={t('cylinders.scan.change')}
            onPress={() => navigation.goBack()}
            variant="ghost"
            fullWidth={false}
            style={styles.ghost}
          />
        </View>
        <Text variant="title" accessibilityLiveRegion="polite" testID="cylinders.count">
          {t('cylinders.scan.count', { count: state.added.length })}
        </Text>

        {card ? null : permission && !allowed ? (
          <View style={styles.permission}>
            <Icon name="scan" size={48} tone="brand" />
            <Text align="center">{permission.canAskAgain ? t('scan.camera.why') : t('scan.camera.blocked')}</Text>
            {permission.canAskAgain ? (
              <Button label={t('scan.camera.allow')} icon="scan" onPress={() => void requestPermission()} fullWidth={false} />
            ) : (
              <Button
                label={t('scan.camera.openSettings')}
                variant="secondary"
                onPress={() => void Linking.openSettings().catch(() => undefined)}
                fullWidth={false}
              />
            )}
          </View>
        ) : (
          <QrReader
            active={cameraOn}
            onRead={onRead}
            frameTone={frameToneOf(state.strip)}
            failed={cameraFailed}
            onFailed={onCameraFailed}
            starting={!allowed}
          />
        )}

        <Strip
          strip={state.strip}
          onFix={fixFromStrip}
          onCallOffice={office.phone ? office.call : null}
          onChange={() => navigation.goBack()}
        />

        {card ? (
          <CardBody
            card={card}
            batch={batch}
            serialError={fieldWords(state.fields.serial, t)}
            tareError={fieldWords(state.fields.tare, t)}
            oldSize={oldHistory.data?.cylinder.size.label ?? null}
            onTare={(text) => dispatch({ type: 'tare', text })}
            onSerial={(text) => dispatch({ type: 'serialText', text })}
            onOtherDate={() => setSheet('cardMonth')}
            onScanAgain={() => dispatch({ type: 'scanAgain' })}
          />
        ) : null}

        {state.added.length > 0 ? (
          <View style={styles.group}>
            <Text variant="label" tone="secondary" accessibilityRole="header">
              {t('cylinders.scan.listTitle')}
            </Text>
            <Card padding={0}>
              {state.added.map((row, index) => (
                <View key={row.id}>
                  {index > 0 ? <View style={styles.divider} /> : null}
                  <ListRow
                    title={addedRowText(row, t)}
                    trailing={
                      <Button label={t('cylinders.scan.fix')} onPress={() => fixFromRow(row)} variant="ghost" fullWidth={false} />
                    }
                  />
                </View>
              ))}
            </Card>
          </View>
        ) : null}

        {!card ? (
          state.typed.open ? (
            <View style={styles.group}>
              <SerialField
                value={state.typed.text}
                onChangeText={(text) => dispatch({ type: 'typedText', text })}
                letters={state.typed.letters}
                onLettersChange={(letters) => dispatch({ type: 'typedLetters', letters })}
                error={fieldWords(state.typed.error, t)}
                autoFocus
                testID="cylinders.typed"
              />
              <Button
                label={t('common.actions.next')}
                onPress={() => dispatch({ type: 'read', text: state.typed.text, entryMethod: 'TYPED', maker: makerRef.current })}
                variant="secondary"
                disabled={!state.typed.text.trim()}
                testID="cylinders.typedNext"
              />
            </View>
          ) : (
            <Button
              label={t('cylinders.scan.typeSerial')}
              onPress={() => dispatch({ type: 'typeOpen' })}
              icon="keyboard"
              variant="ghost"
              fullWidth={false}
              style={styles.ghost}
              testID="cylinders.typeSerial"
            />
          )
        ) : null}
      </View>

      <MonthPickerSheet
        visible={sheet === 'cardMonth'}
        value={card?.testDate ?? batch.testDate}
        onDone={(testDate) => {
          dispatch({ type: 'cardDate', testDate: testDate === batch.testDate ? null : testDate });
          setSheet(null);
        }}
        onClose={() => setSheet(null)}
        testID="cylinders.cardMonth"
      />
      <CylinderFixSheet
        visible={sheet === 'fix'}
        target={fix?.target ?? null}
        values={fix?.values ?? null}
        loadError={fix?.historyCode && history.isError ? history.error : null}
        onRetryLoad={() => void history.refetch()}
        makers={makers.data ?? []}
        sizes={sizeOptions}
        onChange={(values) => setFix((current) => (current ? { ...current, values } : current))}
        onPickDate={() => switchSheet('fixMonth')}
        onMoreMakers={() => switchSheet('fixMakers')}
        onSaved={onFixSaved}
        onClose={() => {
          setSheet(null);
          setFix(null);
        }}
      />
      <MonthPickerSheet
        visible={sheet === 'fixMonth'}
        value={fix?.values?.testDate ?? null}
        onDone={(testDate) => {
          setFix((current) => (current?.values ? { ...current, values: { ...current.values, testDate } } : current));
          switchSheet('fix');
        }}
        onClose={() => switchSheet('fix')}
        testID="cylinders.fixMonth"
      />
      <PickerSheet<string>
        visible={sheet === 'fixMakers'}
        title={t('cylinders.batch.maker')}
        items={(makers.data ?? []).map((row) => ({
          key: row.id,
          value: row.id,
          title: row.name,
          subtitle: row.shortName,
          selected: row.id === fix?.values?.makerId,
        }))}
        onPick={(makerId) => setFix((current) => (current?.values ? { ...current, values: { ...current.values, makerId } } : current))}
        onClose={() => switchSheet('fix')}
        testID="cylinders.fixMakers"
      />
    </Screen>
  );
}

/** The result strip under the camera, with its one action when it has one. */
function Strip({
  strip,
  onFix,
  onCallOffice,
  onChange,
}: {
  strip: AddStrip;
  onFix: (cylinderId: string, label: string) => void;
  onCallOffice: (() => void) | null;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const look = STRIP_LOOKS[strip.kind];
  const problem = strip.kind === 'notSerial' || strip.kind === 'otherShop' || strip.kind === 'refused';
  const words =
    strip.kind === 'refused'
      ? toUserMessage(new ApiError({ status: null, code: strip.code, details: strip.details }), t)
      : stripText(strip, t);
  return (
    <View
      accessibilityRole={problem ? 'alert' : undefined}
      accessibilityLiveRegion={problem ? 'assertive' : 'polite'}
      style={[styles.strip, { backgroundColor: look.background }, strip.kind === 'idle' ? styles.stripIdle : null]}
      testID="cylinders.strip"
    >
      <View style={styles.stripWords}>
        <Icon name={look.icon} size={32} tone={look.iconTone} />
        <Text variant="bodyStrong" tone={look.text} style={styles.flex}>
          {words}
        </Text>
      </View>
      {strip.kind === 'already' && strip.cylinderId ? (
        <Button
          label={t('cylinders.scan.fix')}
          onPress={() => onFix(strip.cylinderId as string, strip.label)}
          variant="ghost"
          fullWidth={false}
        />
      ) : strip.kind === 'otherShop' && onCallOffice ? (
        <Button label={t('common.actions.callOffice')} onPress={onCallOffice} icon="call" variant="inverse" fullWidth={false} />
      ) : strip.kind === 'refused' && strip.change ? (
        <Button label={t('cylinders.scan.change')} onPress={onChange} variant="inverse" fullWidth={false} />
      ) : null}
    </View>
  );
}

/** The card of the cylinder just read: its serial and T.W (or, for an old label, the serial to type). */
function CardBody({
  card,
  batch,
  serialError,
  tareError,
  oldSize,
  onTare,
  onSerial,
  onOtherDate,
  onScanAgain,
}: {
  card: AddCard;
  batch: Batch;
  serialError: string | null;
  tareError: string | null;
  oldSize: string | null;
  onTare: (text: string) => void;
  onSerial: (text: string) => void;
  onOtherDate: () => void;
  onScanAgain: () => void;
}) {
  const { t } = useTranslation();
  const ownDate = card.testDate && card.testDate !== batch.testDate ? card.testDate : null;
  const scanAgain = (
    <Button label={t('cylinders.scan.scanAgain')} onPress={onScanAgain} variant="ghost" fullWidth={false} style={styles.ghost} />
  );
  return (
    <Card testID="cylinders.card">
      <View style={styles.cardStack}>
        {card.mode === 'new' ? (
          <View style={styles.serialRow}>
            <Text variant="title" tabular style={styles.flex}>
              {t('cylinders.scan.serialValue', { serial: card.serial })}
            </Text>
            {scanAgain}
          </View>
        ) : (
          <>
            <Text variant="heading">
              {oldSize
                ? t('cylinders.scan.oldLabel', { label: card.oldLabel, size: oldSize })
                : t('cylinders.scan.oldLabelNoSize', { label: card.oldLabel })}
            </Text>
            <Text tone="secondary">{t('cylinders.scan.oldLabelHelp')}</Text>
            <SerialField value={card.serialText} onChangeText={onSerial} error={serialError} autoFocus testID="cylinders.oldSerial" />
          </>
        )}
        <TareField value={card.tare} onChangeText={onTare} error={tareError} autoFocus={card.mode === 'new'} testID="cylinders.tare" />
        {ownDate ? <Text tone="brand">{t('cylinders.scan.thisDate', { testDate: formatTestMonth(ownDate) })}</Text> : null}
        <Button label={t('cylinders.scan.otherDate')} onPress={onOtherDate} variant="ghost" fullWidth={false} style={styles.ghost} />
        {card.mode === 'oldLabel' ? scanAgain : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
  group: { gap: space.sm },
  flex: { flex: 1 },
  batchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  ghost: { paddingHorizontal: space.sm, marginStart: -space.sm },
  permission: { alignItems: 'center', gap: space.md, paddingVertical: space.xl },
  strip: { borderRadius: radius.md, padding: space.md, gap: space.sm },
  stripIdle: { borderWidth: 1, borderColor: colors.border },
  stripWords: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cardStack: { gap: space.md },
  serialRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  divider: { height: 1, backgroundColor: colors.border },
});
