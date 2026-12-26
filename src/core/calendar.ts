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
