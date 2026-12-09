import { useMemo, useState } from 'react';
import type { CylinderMakerDto } from '@smartfleet/shared-types';
import { normalizeMakerShortName, suggestMakerShortName } from '@smartfleet/shared-utils';
import { useTranslation } from 'react-i18next';
import { errorDetails, messageFor } from '../../api/errors';
import { formatNumber } from '../../i18n/format';
import { Button, Chip, Drawer, EmptyState, ErrorState, Field, InlineAlert, Table, TextInput, ToggleChip, useToast, type TableColumn } from '../../ui';
import { useCreateMaker, useCylinderMakers, useInvalidateMakers, useUpdateMaker } from './api';
import { saveFailure } from './failure';
import './cylinders.css';

/** A maker being added (null id) or edited. */
interface MakerDraft {
  maker: CylinderMakerDto | null;
}

/**
 * Add or edit a maker (b1208 cylinders §8.1): Name, and Short name, suggested from the name as it is typed ("Fast
 * Gas" → "FAS") until the office edits it; once cylinders use it, the short name stays ("Used on cylinders: it
 * stays."). A name or short name already taken says so under its field, in the catalogue's words.
 */
function MakerDrawer({ draft, onClose }: { draft: MakerDraft; onClose: () => void }) {
  const { t } = useTranslation(['cylinders', 'common']);
  const toast = useToast();
  const invalidate = useInvalidateMakers();
  const create = useCreateMaker();
  const update = useUpdateMaker();
  const editing = draft.maker;
  const locked = Boolean(editing?.shortNameLocked);
  const [name, setName] = useState(editing?.name ?? '');
  const [shortName, setShortName] = useState(editing?.shortName ?? '');
  const [shortEdited, setShortEdited] = useState(Boolean(editing));
  const [pressed, setPressed] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; shortName?: string; form?: string }>({});
  const busy = create.isPending || update.isPending;

  const nameTrimmed = name.trim();
  const short = normalizeMakerShortName(shortName);
  const nameError = pressed && nameTrimmed.length < 2 ? t('makers.nameMissing') : errors.name;
  const shortError =
    pressed && !shortName.trim() ? t('makers.shortMissing') : pressed && !short ? t('makers.shortInvalid') : errors.shortName;

  const onName = (value: string) => {
    setName(value);
    // The short name follows the name until the office types one itself.
    if (!shortEdited && !locked) setShortName(suggestMakerShortName(value));
  };

  const showError = (error: unknown) => {
    const name = errorDetails(error, 'CYLINDER_MAKER_NAME_TAKEN');
    if (name) return setErrors({ name: messageFor(error) });
    if (errorDetails(error, 'CYLINDER_MAKER_SHORT_TAKEN') || errorDetails(error, 'CYLINDER_MAKER_SHORT_LOCKED')) {
      return setErrors({ shortName: messageFor(error) });
    }
    return setErrors({ form: saveFailure(error) });
  };

  const save = () => {
    if (busy) return;
    setPressed(true);
    setErrors({});
    if (nameTrimmed.length < 2 || !short) return;
    const done = (message: string) => {
      toast.success(message);
      void invalidate();
      onClose();
    };
    if (!editing) {
      create.mutate({ name: nameTrimmed, shortName: short }, { onSuccess: (maker) => done(t('makers.toastAdded', { name: maker.name })), onError: showError });
      return;
    }
    const body = {
      ...(nameTrimmed !== editing.name ? { name: nameTrimmed } : {}),
      ...(!locked && short !== editing.shortName ? { shortName: short } : {}),
    };
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    update.mutate({ id: editing.id, body }, { onSuccess: (maker) => done(t('makers.toastSaved', { name: maker.name })), onError: showError });
  };

  return (
    <Drawer
      title={editing ? t('makers.editTitle', { name: editing.name }) : t('makers.addTitle')}
      width="md"
      dirty={name !== (editing?.name ?? '') || (!locked && shortName !== (editing?.shortName ?? ''))}
      dismissible={!busy}
      onClose={onClose}
      notice={errors.form ? <InlineAlert tone="danger" live>{errors.form}</InlineAlert> : undefined}
      footer={{
        end: (
          <Button variant="primary" loading={busy} onClick={save}>
            {editing ? t('makers.save') : t('makers.add')}
          </Button>
        ),
      }}
    >
      <div className="sf-cylinders__form">
        <Field label={t('makers.name')} error={nameError ?? null}>
          <TextInput value={name} maxLength={60} autoComplete="off" data-autofocus disabled={busy} onChange={(event) => onName(event.target.value)} />
        </Field>
        <Field label={t('makers.shortName')} hint={locked ? t('makers.locked') : t('makers.shortHint')} error={shortError ?? null}>
          <TextInput
            value={shortName}
            maxLength={6}
            mono
            autoComplete="off"
            readOnly={locked}
            disabled={busy}
            onChange={(event) => {
              setShortEdited(true);
              setShortName(event.target.value.toUpperCase());
            }}
          />
        </Field>
      </div>
    </Drawer>
  );
}

/**
 * Makers (b1208 cylinders §8.1, CYL-014): the makers the stamps name, which the office keeps. Name · Short name ·
 * Cylinders · Status, active first; "Show archived" when any is archived. "Add maker" opens the drawer; each row has
 * Edit and Archive (or Restore), which acts at once: it can be undone. No money.
 */
export function MakersPage() {
  const { t } = useTranslation(['cylinders', 'common']);
  const toast = useToast();
  const makers = useCylinderMakers(true);
  const update = useUpdateMaker();
  const invalidate = useInvalidateMakers();
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState<MakerDraft | null>(null);
  const anyArchived = (makers.data ?? []).some((maker) => !maker.isActive);
  const rows = useMemo(() => (makers.data ?? []).filter((maker) => showArchived || maker.isActive), [makers.data, showArchived]);

  const setActive = (maker: CylinderMakerDto, isActive: boolean) => {
    update.mutate(
      { id: maker.id, body: { isActive } },
      {
        onSuccess: () => {
          toast.success(isActive ? t('makers.toastRestored', { name: maker.name }) : t('makers.toastArchived', { name: maker.name }));
          void invalidate();
        },
        onError: (error) => toast.error(saveFailure(error)),
      },
    );
  };

  const columns: TableColumn<CylinderMakerDto>[] = [
    { id: 'name', header: t('makers.name'), cell: (maker) => <span className="sf-cylinders__strong">{maker.name}</span>, priority: 1 },
    { id: 'short', header: t('makers.shortName'), cell: (maker) => <span className="sf-record-no">{maker.shortName}</span>, priority: 1 },
    { id: 'cylinders', header: t('makers.cylinders'), align: 'end', cell: (maker) => formatNumber(maker.cylinders ?? 0), priority: 2 },
    {
      id: 'status',
      header: t('makers.status'),
      cell: (maker) => <Chip tone={maker.isActive ? 'success' : 'neutral'}>{maker.isActive ? t('makers.active') : t('makers.archived')}</Chip>,
      priority: 1,
    },
    {
      id: 'actions',
      header: <span className="sr-only">{t('makers.edit')}</span>,
      align: 'end',
      cell: (maker) => (
        <span className="sf-cylinders__row-actions">
          <Button size="sm" variant="ghost" aria-label={t('makers.editFor', { name: maker.name })} onClick={() => setDraft({ maker })}>
            {t('makers.edit')}
          </Button>
          {maker.isActive ? (
            <Button size="sm" variant="ghost-danger" aria-label={t('makers.archiveFor', { name: maker.name })} onClick={() => setActive(maker, false)}>
              {t('makers.archive')}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" aria-label={t('makers.restoreFor', { name: maker.name })} onClick={() => setActive(maker, true)}>
              {t('makers.restore')}
            </Button>
          )}
        </span>
      ),
      priority: 1,
    },
  ];

  return (
    <div className="sf-cylinders__tab">
      <div className="sf-cylinders__toolbar">
        {anyArchived ? <ToggleChip label={t('makers.showArchived')} pressed={showArchived} onChange={setShowArchived} /> : <span />}
        <Button variant="primary" onClick={() => setDraft({ maker: null })}>
          {t('makers.add')}
        </Button>
      </div>
      <Table<CylinderMakerDto>
        caption={t('makers.caption')}
        columns={columns}
        rows={rows}
        rowKey={(maker) => maker.id}
        state={makers.isPending ? 'loading' : makers.isError && !makers.data ? 'error' : 'ready'}
        empty={<EmptyState compact title={t('makers.empty')} />}
        error={<ErrorState compact error={makers.error} title={t('makers.loadFailed')} onRetry={() => void makers.refetch()} retrying={makers.isFetching} />}
      />
      {draft ? <MakerDrawer draft={draft} onClose={() => setDraft(null)} /> : null}
    </div>
  );
}
