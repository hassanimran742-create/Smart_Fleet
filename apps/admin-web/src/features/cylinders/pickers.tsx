import { useId, useMemo } from 'react';
import type { DistributorDto } from '@smartfleet/shared-types';
import { useTranslation } from 'react-i18next';
import { Field, SearchSelect, Select } from '../../ui';
import { testYears } from './paste';

/** From this many distributors the picker is a search box (UX_ADMIN §1.4). */
const SEARCH_FROM = 7;

/** The month names, in English, from the browser (data, like a date). */
function monthName(month: number): string {
  return new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2000, month - 1, 1));
}

/** "Distributor": a Select, or a search box from 7 distributors (b1208 cylinders §8.1). */
export function DistributorPicker({
  distributors,
  value,
  onChange,
  label,
  placeholder,
  error,
  disabled,
}: {
  distributors: readonly DistributorDto[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  placeholder: string;
  error?: string | null;
  disabled?: boolean;
}) {
  const sorted = useMemo(() => [...distributors].sort((a, b) => a.businessName.localeCompare(b.businessName)), [distributors]);
  return (
    <Field label={label} error={error ?? null}>
      {sorted.length >= SEARCH_FROM ? (
        <SearchSelect
          options={sorted.map((d) => ({ value: d.id, label: d.businessName }))}
          value={value || null}
          onChange={(id) => onChange(id ?? '')}
          placeholder={placeholder}
          disabled={disabled}
        />
      ) : (
        <Select
          value={value}
          placeholder={placeholder}
          options={sorted.map((d) => ({ value: d.id, label: d.businessName }))}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      )}
    </Field>
  );
}

/** "Test date (T.D)": the month and the year of the stamp, two Selects side by side. */
export function TestMonthPicker({
  month,
  year,
  onChange,
  label,
  error,
  disabled,
}: {
  month: string;
  year: string;
  onChange: (next: { month: string; year: string }) => void;
  label: string;
  error?: string | null;
  disabled?: boolean;
}) {
  const { t } = useTranslation('cylinders');
  // The label names the month box; the year box has its own id and name.
  const yearId = useId();
  const months = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => {
        const number = String(index + 1).padStart(2, '0');
        return { value: number, label: t('add.monthOption', { number, name: monthName(index + 1) }) };
      }),
    [t],
  );
  const years = useMemo(() => testYears().map((value) => ({ value, label: value })), []);
  return (
    <Field label={label} error={error ?? null}>
      <div className="sf-cylinders__month">
        <Select
          aria-label={t('add.month')}
          value={month}
          placeholder={t('add.month')}
          options={months}
          onChange={(event) => onChange({ month: event.target.value, year })}
          disabled={disabled}
        />
        <Select
          id={yearId}
          aria-label={t('add.year')}
          value={year}
          placeholder={t('add.year')}
          options={years}
          onChange={(event) => onChange({ month, year: event.target.value })}
          disabled={disabled}
        />
      </div>
    </Field>
  );
}
