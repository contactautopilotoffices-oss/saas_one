const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const INDIA_OFFSET = 5.5 * HOUR;

export const indiaDay = (date: Date) => new Date(+date + INDIA_OFFSET).toISOString().slice(0, 10);
export const indiaDayStart = (date: Date) => Math.floor((+date + INDIA_OFFSET) / DAY) * DAY - INDIA_OFFSET;
export const indiaWeekday = (date: Date) => new Date(+date + INDIA_OFFSET).getUTCDay();
export const indiaWeekStart = (date: Date) => new Date(indiaDayStart(date) - ((indiaWeekday(date) + 6) % 7) * DAY);

export const isWorkingDay = (date: Date, holidays: readonly string[] = []) => indiaWeekday(date) !== 0 && !holidays.includes(indiaDay(date));
export function workingHoursBetween(from: Date, to: Date, holidays: readonly string[] = []): number {
  if (!(from < to)) return 0;
  const start = indiaDayStart(from);
  const weeks = Math.floor((+to - +from) / (7 * DAY));
  const remainderStart = +from + weeks * 7 * DAY;
  let work = weeks * 6 * DAY;
  for (let day = start + weeks * 7 * DAY; day < +to; day += DAY) {
    if (indiaWeekday(new Date(day)) !== 0) {
      work += Math.min(day + DAY, +to) - Math.max(day, remainderStart);
    }
  }
  for (const holiday of new Set(holidays)) {
    const date = new Date(`${holiday}T00:00:00+05:30`);
    if (indiaWeekday(date) === 0) continue;
    work -= Math.max(0, Math.min(+date + DAY, +to) - Math.max(+date, +from));
  }
  return work / HOUR;
}

/** Count working dates after the opening date for ageing and reporting. */
export function workingDaysBetween(from: Date, to: Date, holidays: readonly string[] = []): number {
  if (!(from < to)) return 0;
  return workingHoursBetween(new Date(indiaDayStart(from) + DAY), new Date(indiaDayStart(to) + DAY), holidays) / 24;
}

export function addWorkingDays(from: Date, days: number, holidays: readonly string[] = []): Date {
  let date = +from;
  const direction = Math.sign(days);
  while (days * direction > 0) {
    date += direction * DAY;
    if (isWorkingDay(new Date(date), holidays)) days -= direction;
  }
  return new Date(date);
}
