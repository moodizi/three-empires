/** Fixed 365-day calendar (no leap years) so dates are pure functions of the tick counter. Tick 0 = 1 Jan 610. */
export const START_YEAR = 610;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export interface GameDate { year: number; month: number; day: number }
export function dateFromTick(tick: number): GameDate {
  const year = START_YEAR + Math.floor(tick / 365);
  let d = tick % 365;
  let month = 0;
  while (d >= MONTH_DAYS[month]!) { d -= MONTH_DAYS[month]!; month++; }
  return { year, month: month + 1, day: d + 1 };
}
export function tickFromYear(year: number): number { return (year - START_YEAR) * 365; }

const MONTH_START = new Int16Array(12); { let a = 0; for (let m = 0; m < 12; m++) { MONTH_START[m] = a; a += MONTH_DAYS[m]!; } }
const MONTH_AT_START = new Int8Array(365).fill(-1); for (let m = 0; m < 12; m++) MONTH_AT_START[MONTH_START[m]!] = m;
/** True on day 1 of each month. */
export function isMonthStart(tick: number): boolean { return MONTH_AT_START[tick % 365]! >= 0; }
/** Length in days of the month that ENDED just before this tick (valid when isMonthStart(tick)). */
export function prevMonthDays(tick: number): number { const m = MONTH_AT_START[tick % 365]!; return MONTH_DAYS[(m + 11) % 12]!; }
