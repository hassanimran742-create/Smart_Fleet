import { useEffect, useMemo, type ClipboardEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { errorDetails, fieldMessages, toApiError } from '../../api/errors';
import { Button, ErrorState, Field, FilterChips, IconButton, InlineAlert, Select, SkeletonText, TextInput, useToast } from '../../ui';
import { useDistributors } from '../distributors/api';
import { useAddForm } from './addDraft';
import { addedTitle, addedToast, formProblems, type AddBatchFields } from './addForm';
import { useCylinderMakers, useCylinderSizes, useRegisterCylinders } from './api';
import { saveFailure } from './failure';
import { conflictProblems, countFilled, fieldProblems, isMultiPaste, registerBody, rowProblemWords, sizeWords, testMonthOf } from './paste';
import { DistributorPicker, TestMonthPicker } from './pickers';
import './cylinders.css';

export interface AddCylindersPageProps {
  /** "Print stickers for these": the Stickers tab with them ticked. */
  onPrint: (distributorId: string, ids: string[]) => void;
  /** "Manage makers": the Makers tab. */
  onManageMakers: () => void;
}

/**
 * Add cylinders (b1208 change 8, cylinders §8.1; CYL-011): the office adds a batch of stamped cylinders to a
 * distributor's store. 1. Distributor ("They start in Ahmed Gas Store."). 2. The batch: maker, size, test date (T.D),
 * full or empty. 3. One row per cylinder: serial (S.NO) and tare (T.W); pasting from Excel into a Serial cell fills
 * the rows. 4. One main button, "Add 12 cylinders" (`POST /cylinders/register`, typed in). It stays pressable and
 * points at what is missing; nothing is added while any row is red (the server's "already added", "another
 * distributor's cylinder" and old labels mark their rows). Then a result card with "Print stickers for these". No
 * money.
 *
 * b1208 review: the form's state and its rules are `addForm.ts` (unique row ids, a batch change clears the server's
 * red rows, a removed row takes its problem with it, the count of what was really added), kept in `addDraft.ts` so
 * leaving the tab or following an old label's link loses nothing.
 */
export function AddCylindersPage({ onPrint, onManageMakers }: AddCylindersPageProps) {
  const { t } = useTranslation(['cylinders', 'common']);
  const toast = useToast();
  const distributors = useDistributors();
  const makers = useCylinderMakers(false);
  const sizes = useCylinderSizes();
  const register = useRegisterCylinders();
  const [form, dispatch] = useAddForm();
  const { batch, rows, serverProblems, pressed, alert, added } = form;
  const { distributorId, makerId, sizeId, month, year, state } = batch;
  const busy = register.isPending;

  // Only one distributor: it is the one.
  useEffect(() => {
    const only = distributors.data?.length === 1 ? distributors.data[0] : undefined;
    if (!distributorId && only) dispatch({ type: 'batch', patch: { distributorId: only.id } });
  }, [distributors.data, distributorId, dispatch]);

  const distributor = distributors.data?.find((d) => d.id === distributorId) ?? null;
  const store = distributor?.store ?? null;
  const count = countFilled(rows);
  const testDate = testMonthOf(month, year);
  const problems = useMemo(() => formProblems({ rows, serverProblems }), [rows, serverProblems]);

  /** A batch change: it also clears the server's red rows (RV-WEB-1). */
  const setBatch = (patch: Partial<AddBatchFields>) => dispatch({ type: 'batch', patch });

  const edit = (id: number, patch: { serial?: string; tare?: string }) => dispatch({ type: 'edit', id, patch });

  const onPaste = (index: number) => (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!isMultiPaste(text)) return;
    event.preventDefault();
    dispatch({ type: 'paste', index, text });
  };

  const needs = {
    distributor: !distributorId ? t('add.needDistributor') : null,
    maker: !makerId ? t('add.needMaker') : null,
    size: !sizeId ? t('add.needSize') : null,
    testDate: !testDate ? t('add.needTestDate') : null,
    rows: count === 0 ? t('add.needRows') : null,
  };

  const submit = () => {
    if (busy) return;
    dispatch({ type: 'press' });
    if (Object.values(needs).some(Boolean) || !store) return;
    if (problems.size > 0) {
      dispatch({ type: 'alert', alert: t('add.fixRows') });
      return;
    }
    // The rows this press sends: the server names its refusals by their place in the body.
    const sent = rows;
    const body = registerBody({ distributorId, makerId, cylinderTypeId: sizeId, testDate: testDate as string, state }, sent);
    register.mutate(body, {
      onSuccess: (result) => {
        const name = distributor?.businessName ?? '';
        // RV-WEB-4: only what was written counts as added; the rest "were already there".
        toast.success(addedToast(result, name));
        dispatch({ type: 'added', added: { distributorId, distributor: name, result } });
      },
      onError: (error) => {
        const conflict = errorDetails(error, 'CYLINDER_ALREADY_REGISTERED');
        if (conflict) {
          dispatch({ type: 'serverProblems', problems: conflictProblems(sent, conflict), alert: t('add.fixRows') });
          return;
        }
        const fields = toApiError(error).fields;
        const marked = fieldProblems(sent, fields);
        if (marked.size > 0) {
          dispatch({ type: 'serverProblems', problems: marked, alert: t('add.fixRows') });
          return;
        }
        // A batch field (the test month) or anything else: its own words; a lost connection "Not sent. Tap again.".
        const [first] = Object.values(fieldMessages(error));
        dispatch({ type: 'alert', alert: first ?? saveFailure(error) });
      },
    });
  };

  if (added) {
    return (
      <div className="sf-cylinders__tab">
        <section className="sf-cylinders__card" aria-labelledby="cylinders-added">
          <h2 id="cylinders-added" className="sf-cylinders__heading">
            {addedTitle(added.result)}
          </h2>
          <ul className="sf-cylinders__labels">
            {added.result.items.map((item) => (
              <li key={item.id} className="sf-record-no">
                {item.label}
              </li>
            ))}
          </ul>
          <div className="sf-cylinders__actions">
            <Button onClick={() => dispatch({ type: 'again' })}>{t('add.result.again')}</Button>
            <Button variant="primary" onClick={() => onPrint(added.distributorId, added.result.items.map((item) => item.id))}>
              {t('add.result.print')}
            </Button>
          </div>
        </section>
      </div>
    );
  }

  if (distributors.isPending || makers.isPending || sizes.isPending) return <SkeletonText lines={6} />;
  // A list the form needs didn't load: say so, with Try again, never an empty form.
  const failed = [distributors, makers, sizes].find((query) => query.isError && !query.data);
  if (failed) {
    const retry = () => {
      for (const query of [distributors, makers, sizes]) if (query.isError) void query.refetch();
    };
    return <ErrorState error={failed.error} onRetry={retry} retrying={distributors.isFetching || makers.isFetching || sizes.isFetching} />;
  }

  return (
    <div className="sf-cylinders__tab">
      {alert ? (
        <InlineAlert tone="danger" live>
          {alert}
        </InlineAlert>
      ) : null}

      <section className="sf-cylinders__card">
        <DistributorPicker
          distributors={distributors.data ?? []}
          value={distributorId}
          onChange={(id) => setBatch({ distributorId: id })}
          label={t('add.distributor')}
          placeholder={t('add.pickDistributor')}
          error={pressed ? needs.distributor : null}
          disabled={busy}
        />
        {distributor ? (
          store ? (
            <p className="sf-cylinders__muted">{t('add.startsIn', { store: store.name })}</p>
          ) : (
            <InlineAlert tone="danger">{t('add.noStore', { distributor: distributor.businessName })}</InlineAlert>
          )
        ) : null}
      </section>

      <section className="sf-cylinders__card" aria-labelledby="cylinders-batch">
        <h2 id="cylinders-batch" className="sf-cylinders__heading">
          {t('add.batch')}
        </h2>
        <div className="sf-cylinders__batch">
          <Field label={t('add.maker')} error={pressed ? needs.maker : null}>
            <Select
              value={makerId}
              placeholder={t('add.pickMaker')}
              options={(makers.data ?? []).map((maker) => ({ value: maker.id, label: t('pick.choice', { name: maker.name, shortName: maker.shortName }) }))}
              onChange={(event) => setBatch({ makerId: event.target.value })}
              disabled={busy}
            />
          </Field>
          <Field label={t('add.size')} error={pressed ? needs.size : null}>
            <Select
              value={sizeId}
              placeholder={t('add.pickSize')}
              options={(sizes.data ?? []).map((size) => ({ value: size.id, label: sizeWords(size) }))}
              onChange={(event) => setBatch({ sizeId: event.target.value })}
              disabled={busy}
            />
          </Field>
          <TestMonthPicker
            month={month}
            year={year}
            label={t('add.testDate')}
            error={pressed ? needs.testDate : null}
            disabled={busy}
            onChange={(next) => setBatch({ month: next.month, year: next.year })}
          />
          <Field label={t('add.state')}>
            <FilterChips<'FULL' | 'EMPTY'>
              options={[
                { value: 'FULL', label: t('add.states.FULL') },
                { value: 'EMPTY', label: t('add.states.EMPTY') },
              ]}
              value={state}
              onChange={(next) => setBatch({ state: next })}
            />
          </Field>
        </div>
        {(makers.data ?? []).length === 0 ? <p className="sf-cylinders__muted">{t('add.noMakers')}</p> : null}
        <Button variant="ghost" size="sm" onClick={onManageMakers}>
          {t('add.manageMakers')}
        </Button>
      </section>

      <section className="sf-cylinders__card" aria-labelledby="cylinders-rows">
        <div className="sf-cylinders__toolbar">
          <h2 id="cylinders-rows" className="sf-cylinders__heading">
            {t('add.cylinders')}
          </h2>
          <span className="sf-cylinders__muted" aria-live="polite">
            {t('add.count', { count })}
          </span>
        </div>
        <p className="sf-cylinders__muted">{t('add.pasteHint')}</p>
        {pressed && needs.rows ? <p className="sf-cylinders__error">{needs.rows}</p> : null}
        <ol className="sf-cylinders__rows">
          {rows.map((row, index) => {
            const problem = problems.get(row.id) ?? null;
            const words = problem && (pressed || serverProblems.has(row.id)) ? rowProblemWords(problem) : null;
            const oldLabel = problem?.kind === 'oldLabel' ? problem.label : null;
            return (
              <li key={row.id} className="sf-cylinders__row">
                <div className="sf-cylinders__row-fields">
                  <TextInput
                    mono
                    aria-label={t('add.serialFor', { n: index + 1 })}
                    placeholder={index === 0 ? t('add.serial') : undefined}
                    value={row.serial}
                    maxLength={60}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={words ? true : undefined}
                    disabled={busy}
                    onChange={(event) => edit(row.id, { serial: event.target.value })}
                    onPaste={onPaste(index)}
                  />
                  <TextInput
                    aria-label={t('add.tareFor', { n: index + 1 })}
                    placeholder={index === 0 ? t('add.tare') : undefined}
                    value={row.tare}
                    inputMode="decimal"
                    maxLength={6}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => edit(row.id, { tare: event.target.value })}
                  />
                  <IconButton
                    icon={X}
                    size="sm"
                    label={t('add.removeRow', { n: index + 1 })}
                    disabled={busy || rows.length === 1}
                    onClick={() => dispatch({ type: 'removeRow', id: row.id })}
                  />
                </div>
                {words ? (
                  <p className="sf-cylinders__error">
                    {words}
                    {oldLabel ? (
                      <>
                        {' '}
                        <Link to="/cylinders/find/$number" params={{ number: oldLabel }} className="sf-cylinders__link">
                          {t('add.row.openOld', { label: oldLabel })}
                        </Link>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
        <div>
          <Button variant="ghost" icon={Plus} onClick={() => dispatch({ type: 'addRow' })} disabled={busy}>
            {t('add.addRow')}
          </Button>
        </div>
      </section>

      <div className="sf-cylinders__actions">
        <Button
          variant="primary"
          loading={busy}
          onClick={submit}
          disabled={Boolean(distributor && !store)}
          disabledReason={distributor && !store ? t('add.noStore', { distributor: distributor.businessName }) : undefined}
        >
          {count > 0 ? t('add.submit', { count }) : t('add.submitNone')}
        </Button>
      </div>
    </div>
  );
}
