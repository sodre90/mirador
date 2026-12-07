/** Six whole weeks from the one holding the month's 1st, each starting on `firstDay` (1 Monday … 7 Sunday), so every month's page is the same height. */
export function monthDays(year: number, month: number, firstDay: number): Date[] {
  const lead = (new Date(year, month, 1).getDay() - (firstDay % 7) + 7) % 7;
  return Array.from({ length: 42 }, (_, index) => new Date(year, month, 1 - lead + index));
}

/** 1 Monday … 7 Sunday, as the locale's calendars start their weeks; Monday where the engine can't tell. */
export function firstDayOfWeek(tag: string): number {
  const info = new Intl.Locale(tag) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 1;
}

/** `YYYY-MM-DD` in local time, as `<input type="date">` and the date half of `datetime-local` speak it. */
export const localDateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
