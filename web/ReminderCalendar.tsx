import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { locale, t } from "./i18n/index.ts";
import { firstDayOfWeek, localDateKey, monthDays } from "./month-days.ts";

const monthTitle = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: "full" });
const weekdayName = new Intl.DateTimeFormat(locale, { weekday: "short" });
const firstDay = firstDayOfWeek(locale);

const DAY_STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

const dayOfKey = (key: string) => {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
};

/**
 * A month of days and a time, drawn in the page rather than by the browser, whose own popup calendar keeps its size
 * whatever Mirador's text size. `value` is `YYYY-MM-DDTHH:MM` in local time, as `datetime-local` speaks it.
 */
export function ReminderCalendar({ value, now, onChange, onEnter }: { value: string; now: Date; onChange: (value: string) => void; onEnter: (value: string) => void }) {
  const words = t.reminders;
  const [dateKey = localDateKey(now), time = "09:00"] = value.split("T");
  const chosen = dayOfKey(dateKey);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [shown, setShown] = useState(() => {
    const opensOn = chosen < today ? today : chosen;
    return { year: opensOn.getFullYear(), month: opensOn.getMonth() };
  });
  const days = monthDays(shown.year, shown.month, firstDay);
  const inShownMonth = (day: Date) => day.getFullYear() === shown.year && day.getMonth() === shown.month;
  const pickable = (day: Date) => inShownMonth(day) && day >= today;
  const tabbable = days.find((day) => pickable(day) && localDateKey(day) === dateKey) ?? days.find(pickable);
  const showsThisMonthOrEarlier = shown.year < today.getFullYear() || (shown.year === today.getFullYear() && shown.month <= today.getMonth());
  const grid = useRef<HTMLDivElement>(null);
  const focusTabbableDay = useRef(true);

  useEffect(() => {
    if (!focusTabbableDay.current) return;
    focusTabbableDay.current = false;
    grid.current?.querySelector<HTMLButtonElement>("[tabindex='0']")?.focus();
  });

  const pick = (day: Date, { focus = false } = {}) => {
    if (day < today) return;
    focusTabbableDay.current = focus;
    onChange(`${localDateKey(day)}T${time}`);
    if (!inShownMonth(day)) setShown({ year: day.getFullYear(), month: day.getMonth() });
  };
  const showMonth = (step: number) => {
    const first = new Date(shown.year, shown.month + step, 1);
    setShown({ year: first.getFullYear(), month: first.getMonth() });
  };

  const onDayKeyDown = (event: KeyboardEvent, day: Date) => {
    const step = DAY_STEPS[event.key];
    if (step) {
      event.preventDefault();
      event.stopPropagation();
      pick(new Date(day.getFullYear(), day.getMonth(), day.getDate() + step), { focus: true });
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      onEnter(`${localDateKey(day)}T${time}`);
    }
  };

  return (
    <div className="reminder-calendar" role="group" aria-label={words.dateTime}>
      <div className="reminder-calendar-head">
        <span aria-live="polite">{monthTitle.format(new Date(shown.year, shown.month, 1))}</span>
        <button type="button" className="icon" aria-label={words.previousMonth} disabled={showsThisMonthOrEarlier} onClick={() => showMonth(-1)}>
          ‹
        </button>
        <button type="button" className="icon" aria-label={words.nextMonth} onClick={() => showMonth(1)}>
          ›
        </button>
      </div>
      <div className="reminder-calendar-days" ref={grid}>
        {days.slice(0, 7).map((day) => (
          <span key={`weekday-${day.getDay()}`} className="reminder-weekday" aria-hidden="true">
            {weekdayName.format(day)}
          </span>
        ))}
        {days.map((day) => {
          const key = localDateKey(day);
          return (
            <button
              key={key}
              type="button"
              className={[inShownMonth(day) ? "" : "other-month", key === localDateKey(today) ? "today" : ""].filter(Boolean).join(" ")}
              aria-label={fullDate.format(day)}
              aria-pressed={key === dateKey}
              disabled={day < today}
              tabIndex={day === tabbable ? 0 : -1}
              onClick={() => pick(day)}
              onKeyDown={(event) => onDayKeyDown(event, day)}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
      <label className="reminder-calendar-time">
        {words.time}
        <input type="time" value={time} onChange={(event) => event.target.value && onChange(`${dateKey}T${event.target.value}`)} />
      </label>
    </div>
  );
}
