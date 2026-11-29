const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const INDIA_OFFSET = 5.5 * HOUR;

export const indiaDay = (date: Date) => new Date(+date + INDIA_OFFSET).toISOString().slice(0, 10);
export const indiaDayStart = (date: Date) => Math.floor((+date + INDIA_OFFSET) / DAY) * DAY - INDIA_OFFSET;
export const indiaWeekday = (date: Date) => new Date(+date + INDIA_OFFSET).getUTCDay();
export const indiaWeekStart = (date: Date) => new Date(indiaDayStart(date) - ((indiaWeekday(date) + 6) % 7) * DAY);

// shortcut: Sundays are the only days excluded, add the organisation's holiday calendar once available.
export function workingHoursBetween(from: Date, to: Date): number {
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
  return work / HOUR;
}

/** Count working dates after the opening date for ageing and reporting. */
export function workingDaysBetween(from: Date, to: Date): number {
  if (!(from < to)) return 0;
  return workingHoursBetween(new Date(indiaDayStart(from) + DAY), new Date(indiaDayStart(to) + DAY)) / 24;
}

export function addWorkingDays(from: Date, days: number): Date {
  let date = +from;
  while (days > 0) {
    date += DAY;
    if (indiaWeekday(new Date(date)) !== 0) days -= 1;
  }
  return new Date(date);
}
