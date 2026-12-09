import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CylinderHistoryDto } from '@smartfleet/shared-types';
import { useTranslation } from 'react-i18next';
import { errorDetails, fieldMessages, messageFor } from '../../api/errors';
import { Button, Drawer, ErrorState, Field, InlineAlert, Select, SkeletonText, Textarea, TextInput, useToast } from '../../ui';
import { cylinderKeys, useCylinderMakers, useCylinderSizes, useSaveStamps } from './api';
import { saveFailure } from './failure';
import { sizeWords } from './paste';
import { TestMonthPicker } from './pickers';
import { isFixing, sizeEditable, stampsBody, stampsFormOf, stampsProblems, type StampsField, type StampsForm } from './stamps';

/** The longest reason the office writes. */
const REASON_MAX = 300;

/** A server field path, as the drawer's field. */
const FIELD_OF: Record<string, StampsField> = {
  makerId: 'makerId',
  serial: 'serial',
  testDate: 'testDate',
  tareKg: 'tareKg',
  reason: 'reason',
};

/**
 * "Add stamps…" / "Fix stamps…" on Find cylinder (b1208 change 8, cylinders §8.2): Maker, Serial (S.NO), Test date
 * (T.D) month and year, Tare (T.W), Size (only while the cylinder is in a store) and, when fixing stamps already
 * set, "Why?" (audited). `PATCH /cylinders/:id/stamps`; "Stamps saved.". An old cylinder keeps its old label's QR,
 * so it is still found by it. `onSaved` gets the cylinder's label after the save ("FAS 240226" once a serial is
 * fixed), so the page can follow it. No money.
 */
export function StampsDrawer({
  history,
  onClose,
  onSaved,
}: {
  history: CylinderHistoryDto;
  onClose: () => void;
  onSaved?: (label: string) => void;
}) {
  const { t } = useTranslation(['cylinders', 'common']);
  const toast = useToast();
  const queryClient = useQueryClient();
  const makers = useCylinderMakers(true);
  const sizes = useCylinderSizes();
  const save = useSaveStamps(history.cylinder.id);
  const fixing = isFixing(history);
  const [form, setForm] = useState<StampsForm>(() => stampsFormOf(history));
  const [pressed, setPressed] = useState(false);
  const [serverErrors, setServerErrors] = useState<Partial<Record<StampsField, string>>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const busy = save.isPending;
  const label = history.cylinder.shortCode ?? history.cylinder.code;

  const problems = pressed ? stampsProblems(form, fixing) : {};
  const errorOf = (field: StampsField) => problems[field] ?? serverErrors[field] ?? null;
  const patch = (next: Partial<StampsForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setServerErrors({});
  };

  // Active makers, and this cylinder's own maker even if it is archived now (the server allows keeping it).
  const currentMakerId = history.cylinder.stamps?.maker?.id;
  const makerOptions = (makers.data ?? [])
    .filter((maker) => maker.isActive || maker.id === currentMakerId)
    .map((maker) => ({ value: maker.id, label: t('pick.choice', { name: maker.name, shortName: maker.shortName }) }));

  // The makers and sizes the drawer offers: a skeleton while they load, Try again if they don't.
  const loading = makers.isPending || sizes.isPending;
  const loadError = makers.isError && !makers.data ? makers.error : sizes.isError && !sizes.data ? sizes.error : null;

  const submit = () => {
    if (busy || loading || loadError) return;
    setPressed(true);
    setAlert(null);
    if (Object.keys(stampsProblems(form, fixing)).length > 0) return;
    save.mutate(stampsBody(form, history, fixing), {
      onSuccess: (saved) => {
        toast.success(t('stamps.saved'));
        void queryClient.invalidateQueries({ queryKey: cylinderKeys.all });
        onClose();
        // A fixed maker or serial changes the label: the page follows it, as the old one may find nothing now.
        if (saved?.label) onSaved?.(saved.label);
      },
      onError: (error) => {
        if (errorDetails(error, 'CYLINDER_ALREADY_REGISTERED')) return setServerErrors({ serial: messageFor(error) });
        if (errorDetails(error, 'CYLINDER_MAKER_ARCHIVED')) return setServerErrors({ makerId: messageFor(error) });
        const fields = fieldMessages(error);
        const mapped: Partial<Record<StampsField, string>> = {};
        for (const [path, message] of Object.entries(fields)) {
          const field = FIELD_OF[path];
          if (field) mapped[field] = message;
        }
        if (Object.keys(mapped).length > 0) return setServerErrors(mapped);
        setAlert(saveFailure(error));
      },
    });
  };

  return (
    <Drawer
      title={fixing ? t('stamps.fixTitle', { label }) : t('stamps.addTitle', { label })}
      width="md"
      dismissible={!busy}
      onClose={onClose}
      notice={alert ? <InlineAlert tone="danger" live>{alert}</InlineAlert> : undefined}
      footer={{
        end: (
          <Button variant="primary" loading={busy} onClick={submit} disabled={loading || Boolean(loadError)}>
            {t('stamps.save')}
          </Button>
        ),
      }}
    >
      {loading ? (
        <SkeletonText lines={5} />
      ) : loadError ? (
        <ErrorState
          compact
          error={loadError}
          onRetry={() => {
            if (makers.isError) void makers.refetch();
            if (sizes.isError) void sizes.refetch();
          }}
          retrying={makers.isFetching || sizes.isFetching}
        />
      ) : (
        <div className="sf-cylinders__form">
          <Field label={t('stamps.maker')} error={errorOf('makerId')}>
            <Select
              value={form.makerId}
              placeholder={t('stamps.pickMaker')}
              options={makerOptions}
              onChange={(event) => patch({ makerId: event.target.value })}
              disabled={busy}
            />
          </Field>
          <Field label={t('stamps.serial')} error={errorOf('serial')}>
            <TextInput
              mono
              value={form.serial}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              data-autofocus
              onChange={(event) => patch({ serial: event.target.value })}
              disabled={busy}
            />
          </Field>
          <TestMonthPicker
            month={form.month}
            year={form.year}
            label={t('stamps.testDate')}
            error={errorOf('testDate')}
            disabled={busy}
            onChange={(next) => patch(next)}
          />
          <Field label={t('stamps.tare')} error={errorOf('tareKg')}>
            <TextInput
              value={form.tare}
              inputMode="decimal"
              maxLength={6}
              endAdornment={t('stamps.tareUnit')}
              className="sf-cylinders__short"
              onChange={(event) => patch({ tare: event.target.value })}
              disabled={busy}
            />
          </Field>
          {sizeEditable(history) ? (
            // The size changes only while the cylinder is in a store (cylinders §5.2 c).
            <Field label={t('stamps.size')}>
              <Select
                value={form.cylinderTypeId}
                options={(sizes.data ?? []).map((size) => ({ value: size.id, label: sizeWords(size) }))}
                onChange={(event) => patch({ cylinderTypeId: event.target.value })}
                disabled={busy}
              />
            </Field>
          ) : null}
          {fixing ? (
            <Field label={t('stamps.why')} hint={t('stamps.whyHint')} error={errorOf('reason')}>
              <Textarea value={form.reason} rows={2} maxLength={REASON_MAX} onChange={(event) => patch({ reason: event.target.value })} disabled={busy} />
            </Field>
          ) : null}
        </div>
      )}
    </Drawer>
  );
}
