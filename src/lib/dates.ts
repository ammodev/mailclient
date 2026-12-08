/** Local-date helpers for the calendar. Weeks start on Monday. */
import type { CalendarEvent } from "@/lib/api";

export const DAY_MS = 86_400_000;

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes());
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

/** The Monday on or before `date`. */
export function startOfWeek(date: Date): Date {
  const day = startOfDay(date);
  return addDays(day, -((day.getDay() + 6) % 7));
}

/** The 6 × 7 days a month view shows. */
export function monthGrid(month: Date): Date[] {
  const first = startOfWeek(startOfMonth(month));
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** `YYYY-MM-DD` of the local date. */
export function dayKey(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function parseDay(value: string): Date {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Start and (exclusive) end of an occurrence as local `Date`s. */
export function eventRange(event: CalendarEvent): { start: Date; end: Date } {
  if (event.allDay) return { start: parseDay(event.start), end: parseDay(event.end) };
  return { start: new Date(event.start), end: new Date(event.end) };
}

/** Whether the occurrence touches the local day starting at `day`. */
export function onDay(event: CalendarEvent, day: Date): boolean {
  const { start, end } = eventRange(event);
  const next = addDays(day, 1);
  if (end.getTime() === start.getTime()) return start >= day && start < next;
  return start < next && end > day;
}

const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const dayLong = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const dayShort = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "short" });

export const formatTime = (date: Date) => time.format(date);
export const formatDayLong = (date: Date) => dayLong.format(date);
export const formatDayShort = (date: Date) => dayShort.format(date);
export const formatMonth = (date: Date) => new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" }).format(date);
export const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

/**
 * "07:15 – 19:30", "Ganztägig", or with dates when it spans days. `compact` is for lists already grouped by the
 * start day: the start date is left out and an end on the next day reads "07:30 +1".
 */
export function formatEventTime(event: CalendarEvent, compact = false): string {
  const { start, end } = eventRange(event);
  if (event.allDay) {
    const last = addDays(end, -1);
    if (sameDay(start, last)) return "Ganztägig";
    return compact ? `Ganztägig bis ${formatDayShort(last)}` : `${formatDayShort(start)} – ${formatDayShort(last)}`;
  }
  if (end.getTime() === start.getTime()) return formatTime(start);
  // An end at midnight belongs to the day before.
  if (sameDay(start, new Date(end.getTime() - 1))) return `${formatTime(start)} – ${formatTime(end)}`;
  if (compact) {
    const days = Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / DAY_MS);
    return days === 1 ? `${formatTime(start)} – ${formatTime(end)} +1` : `${formatTime(start)} – ${formatDayShort(end)}, ${formatTime(end)}`;
  }
  return `${formatDayShort(start)}, ${formatTime(start)} – ${formatDayShort(end)}, ${formatTime(end)}`;
}
