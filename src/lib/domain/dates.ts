import type { IsoDate } from "./types";

const DAY_MS = 86_400_000;

export function parseDate(d: IsoDate): Date {
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}

export function formatIso(d: Date): IsoDate {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: IsoDate, days: number): IsoDate {
  return formatIso(new Date(parseDate(d).getTime() + days * DAY_MS));
}

/** Adds calendar months, clamping the day to the target month's length (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(d: IsoDate, months: number): IsoDate {
  const date = parseDate(d);
  const day = date.getUTCDate();
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return formatIso(target);
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / DAY_MS);
}

export function yearsBetween(from: IsoDate, to: IsoDate): number {
  const a = parseDate(from);
  const b = parseDate(to);
  let years = b.getUTCFullYear() - a.getUTCFullYear();
  if (b.getUTCMonth() < a.getUTCMonth() || (b.getUTCMonth() === a.getUTCMonth() && b.getUTCDate() < a.getUTCDate())) years -= 1;
  return years;
}

/** Due date of period `k` (1-based) from a start date, for a frequency defined by months or days per period. */
export function periodDate(start: IsoDate, k: number, frequency: { monthsPerPeriod?: number; daysPerPeriod?: number }): IsoDate {
  if (frequency.monthsPerPeriod) return addMonths(start, frequency.monthsPerPeriod * k);
  // A frequency defines its period in its lookup meta; never assume one.
  if (!frequency.daysPerPeriod) throw new Error("Repayment frequency has neither monthsPerPeriod nor daysPerPeriod configured.");
  return addDays(start, frequency.daysPerPeriod * k);
}
