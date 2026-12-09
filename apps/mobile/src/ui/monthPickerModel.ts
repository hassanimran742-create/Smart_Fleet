import { formatTestMonth } from '@smartfleet/shared-utils';

/**
 * b1208 (change 8, cylinders.md §6.5): the month sheet's rules, as plain logic (the API's unit tests load it). A
 * cylinder's T.D is a month and a year, stamped "12.25"; the phone has no date control, so the sheet is two rows
 * of chips: "Year" (this year and the 11 before, newest first; "Older" adds 12 more) and "Month" (Jan … Dec).
 * Done is enabled once both are picked, and gives "YYYY-MM".
 */

export const MONTH_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
export type MonthNumber = (typeof MONTH_NUMBERS)[number];

/** Years per "page": this year and the 11 before; "Older" shows the next 12. */
export const YEARS_PER_PAGE = 12;
/** The oldest test year the server accepts (`isTestMonthInRange`). */
export const OLDEST_TEST_YEAR = 1970;

/** Asia/Karachi is UTC+5 all year. */
const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000;

/** This year in Asia/Karachi. */
export function karachiYear(now: Date = new Date()): number {
  return new Date(now.getTime() + KARACHI_OFFSET_MS).getUTCFullYear();
}

/** The year chips, newest first: `pages` × 12 years from this year down, never before 1970. */
export function yearChoices(now: Date, pages = 1): number[] {
  const top = karachiYear(now);
  const count = Math.max(1, pages) * YEARS_PER_PAGE;
  const years: number[] = [];
  for (let year = top; year > top - count && year >= OLDEST_TEST_YEAR; year--) years.push(year);
  return years;
}

/** True while "Older" can add more years. */
export function hasOlderYears(now: Date, pages: number): boolean {
  return karachiYear(now) - Math.max(1, pages) * YEARS_PER_PAGE >= OLDEST_TEST_YEAR;
}

/** Enough pages for a year already picked to show among the chips. */
export function pagesFor(year: number | null, now: Date): number {
  if (year === null) return 1;
  const back = karachiYear(now) - year;
  return back < 0 ? 1 : Math.floor(back / YEARS_PER_PAGE) + 1;
}

export interface MonthPick {
  year: number | null;
  month: MonthNumber | null;
}

/** A value "YYYY-MM" (or nothing) as the two picks. */
export function monthPickOf(value: string | null | undefined): MonthPick {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value ?? '');
  if (!match) return { year: null, month: null };
  return { year: Number(match[1]), month: Number(match[2]) as MonthNumber };
}

/** "YYYY-MM" once both are picked, else null (Done stays off). */
export function testMonthOf(pick: MonthPick): string | null {
  if (pick.year === null || pick.month === null) return null;
  return `${String(pick.year).padStart(4, '0')}-${String(pick.month).padStart(2, '0')}`;
}

/** The preview "12.25", as stamped; null until both are picked. */
export function monthPreview(pick: MonthPick): string | null {
  const value = testMonthOf(pick);
  return value ? formatTestMonth(value) : null;
}
