/** Calendar state: the subscribed feeds, the occurrences of the visible range and the view's position. */
import { create } from "zustand";
import { toast } from "sonner";
import { api, errorText, type CalendarEvent, type CalendarSub } from "@/lib/api";
import { addDays, addMonths, monthGrid, startOfDay, startOfMonth } from "@/lib/dates";

export type CalendarMode = "month" | "agenda";

interface CalendarState {
  subs: CalendarSub[];
  events: CalendarEvent[];
  /** First day of the month on screen. */
  month: Date;
  mode: CalendarMode;
  loading: boolean;
  refreshing: boolean;
  dialog: { open: boolean; sub: CalendarSub | null };
}

export const useCalendar = create<CalendarState>(() => ({
  subs: [],
  events: [],
  month: startOfMonth(new Date()),
  mode: (localStorage.getItem("surfmail.calendarMode") as CalendarMode | null) ?? "month",
  loading: false,
  refreshing: false,
  dialog: { open: false, sub: null },
}));

const set = useCalendar.setState;
const get = useCalendar.getState;

/** The range a mode shows: the full 6-week grid, or from today (in the current month) three months ahead. */
export function visibleRange(month: Date, mode: CalendarMode): { from: Date; to: Date } {
  if (mode === "month") {
    const days = monthGrid(month);
    return { from: days[0], to: addDays(days[days.length - 1], 1) };
  }
  const today = startOfDay(new Date());
  const from = today >= month && today < addMonths(month, 1) ? today : month;
  return { from, to: addMonths(month, 3) };
}

let request = 0;

export async function loadEvents() {
  const { month, mode } = get();
  const { from, to } = visibleRange(month, mode);
  const id = ++request;
  set({ loading: true });
  try {
    const events = await api.calendarEvents(from, to);
    if (id === request) set({ events });
  } catch (e) {
    toast.error("Termine konnten nicht geladen werden", { description: errorText(e) });
  } finally {
    if (id === request) set({ loading: false });
  }
}

export async function loadCalendars() {
  try {
    set({ subs: await api.listCalendars() });
  } catch (e) {
    toast.error("Kalender konnten nicht geladen werden", { description: errorText(e) });
  }
  await loadEvents();
}

export function setMonth(month: Date) {
  set({ month: startOfMonth(month) });
  void loadEvents();
}

export const stepMonth = (delta: number) => setMonth(addMonths(get().month, delta));
export const goToday = () => setMonth(new Date());

export function setMode(mode: CalendarMode) {
  localStorage.setItem("surfmail.calendarMode", mode);
  set({ mode });
  void loadEvents();
}

export async function refreshCalendars(id: string | null = null) {
  set({ refreshing: true });
  try {
    await api.refreshCalendars(id);
  } catch (e) {
    toast.error("Aktualisierung fehlgeschlagen", { description: errorText(e) });
  } finally {
    set({ refreshing: false });
  }
  await loadCalendars();
}

export async function toggleCalendar(sub: CalendarSub) {
  set({ subs: get().subs.map((s) => (s.id === sub.id ? { ...s, enabled: !s.enabled } : s)) });
  try {
    await api.updateCalendar(sub.id, { name: sub.name, url: sub.url, color: sub.color, enabled: !sub.enabled });
  } catch (e) {
    toast.error("Kalender konnte nicht geändert werden", { description: errorText(e) });
  }
  await loadCalendars();
}

export const openCalendarDialog = (sub: CalendarSub | null) => set({ dialog: { open: true, sub } });
export const closeCalendarDialog = () => set({ dialog: { open: false, sub: get().dialog.sub } });
