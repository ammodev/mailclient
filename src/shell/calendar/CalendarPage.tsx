/**
 * The calendar page: subscribed iCalendar feeds on the left, the month grid or the agenda on the right.
 * Feeds are read-only; events open a small detail card.
 */
import { useEffect, useMemo, type ReactNode } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  List,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Trash,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { IconButton, SectionLabel } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, errorText, type CalendarEvent, type CalendarSub } from "@/lib/api";
import {
  DAY_MS,
  WEEKDAYS,
  addDays,
  dayKey,
  eventRange,
  formatDayLong,
  formatEventTime,
  formatMonth,
  formatTime,
  monthGrid,
  onDay,
  sameDay,
  startOfDay,
} from "@/lib/dates";
import { fullDate } from "@/lib/format";
import {
  goToday,
  loadCalendars,
  openCalendarDialog,
  refreshCalendars,
  setMode,
  stepMonth,
  toggleCalendar,
  useCalendar,
  visibleRange,
} from "@/store/calendar";
import { confirmDeleteCalendar } from "./CalendarDialog";

// ---- event pieces ----

function EventDetails({ event, sub }: { event: CalendarEvent; sub?: CalendarSub }) {
  const { start } = eventRange(event);
  return (
    <div className="flex flex-col gap-2.5 p-1">
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-1 size-2.5 shrink-0 rounded-sm" style={{ background: sub?.color }} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 text-title font-semibold text-text [overflow-wrap:anywhere]">{event.title || "(ohne Titel)"}</h3>
          {sub && <span className="text-meta text-text-muted">{sub.name}</span>}
        </div>
      </div>
      <p className="m-0 flex items-start gap-2 text-label text-text">
        <Clock className="mt-0.5 size-3.5 shrink-0 text-text-muted" />
        <span>
          {formatDayLong(start)}
          <br />
          <span className="text-text-muted">{formatEventTime(event)}</span>
        </span>
      </p>
      {event.location && (
        <p className="m-0 flex items-start gap-2 text-label text-text">
          <MapPin className="mt-0.5 size-3.5 shrink-0 text-text-muted" />
          <span className="[overflow-wrap:anywhere]">{event.location}</span>
        </p>
      )}
      {event.description && (
        <p className="m-0 max-h-48 overflow-y-auto border-t border-line pt-2 text-label whitespace-pre-wrap text-text [overflow-wrap:anywhere]">
          {event.description}
        </p>
      )}
      {event.url && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => api.openExternal(event.url).catch((e) => toast.error("Link konnte nicht geöffnet werden", { description: errorText(e) }))}
        >
          <ExternalLink /> Link öffnen
        </Button>
      )}
    </div>
  );
}

function EventPopover({ event, sub, children }: { event: CalendarEvent; sub?: CalendarSub; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger nativeButton={false} render={<div role="button" tabIndex={0} />}>
        {children}
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-80">
        <EventDetails event={event} sub={sub} />
      </PopoverContent>
    </Popover>
  );
}

/** Timed events shorter than a day only show on the day they start (night shifts stay on one day). */
function showsOn(event: CalendarEvent, day: Date): boolean {
  if (event.allDay) return onDay(event, day);
  const { start, end } = eventRange(event);
  if (end.getTime() - start.getTime() < DAY_MS) return sameDay(start, day);
  return onDay(event, day);
}

function Chip({ event, sub }: { event: CalendarEvent; sub?: CalendarSub }) {
  const color = sub?.color ?? "var(--primary)";
  const { start } = eventRange(event);
  return (
    <EventPopover event={event} sub={sub}>
      {event.allDay ? (
        <span
          className="flex h-5 cursor-pointer items-center truncate rounded-[3px] px-1.5 text-meta font-medium text-text outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring"
          style={{ background: `color-mix(in oklab, ${color} 28%, var(--surface))` }}
          title={event.title}
        >
          {event.title || "(ohne Titel)"}
        </span>
      ) : (
        <span
          className="flex h-5 cursor-pointer items-center gap-1.5 truncate rounded-[3px] px-1 text-meta text-text outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          title={`${formatEventTime(event)} ${event.title}`}
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
          <span className="shrink-0 font-mono text-micro text-text-muted tabular-nums">{formatTime(start)}</span>
          <span className="truncate">{event.title || "(ohne Titel)"}</span>
        </span>
      )}
    </EventPopover>
  );
}

// ---- month ----

const MAX_CHIPS = 3;

function MonthView({ events, subs }: { events: CalendarEvent[]; subs: Map<string, CalendarSub> }) {
  const month = useCalendar((s) => s.month);
  const days = useMemo(() => monthGrid(month), [month]);
  const today = startOfDay(new Date());
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b border-line bg-surface">
        {WEEKDAYS.map((d) => (
          <div key={d} className="px-2 py-1.5 font-brand text-micro font-semibold tracking-[0.12em] text-text-muted uppercase">
            {d}
          </div>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
        {days.map((day) => {
          const inMonth = day.getMonth() === month.getMonth();
          const isToday = sameDay(day, today);
          const dayEvents = events.filter((e) => showsOn(e, day));
          const shown = dayEvents.slice(0, dayEvents.length > MAX_CHIPS ? MAX_CHIPS - 1 : MAX_CHIPS);
          const hidden = dayEvents.length - shown.length;
          return (
            <div
              key={dayKey(day)}
              className={cn(
                "flex min-h-0 min-w-0 flex-col gap-0.5 overflow-hidden border-r border-b border-line p-1 [&:nth-child(7n)]:border-r-0",
                inMonth ? "bg-surface" : "bg-canvas",
              )}
            >
              <span
                className={cn(
                  "grid h-5 min-w-5 place-items-center self-start rounded-full px-1 font-mono text-meta tabular-nums",
                  inMonth ? "text-text" : "text-text-faint",
                  isToday && "bg-primary font-semibold text-primary-foreground",
                )}
              >
                {day.getDate()}
              </span>
              {shown.map((event) => (
                <Chip key={event.id} event={event} sub={subs.get(event.calendarId)} />
              ))}
              {hidden > 0 && (
                <Popover>
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        className="h-5 self-start rounded-[3px] px-1 text-meta text-text-muted outline-none hover:bg-muted hover:text-text focus-visible:ring-2 focus-visible:ring-ring"
                      />
                    }
                  >
                    + {hidden} weitere
                  </PopoverTrigger>
                  <PopoverContent side="bottom" align="start" className="w-72">
                    <p className="m-0 px-1 text-label font-semibold text-text">{formatDayLong(day)}</p>
                    <div className="flex flex-col gap-0.5">
                      {dayEvents.map((event) => (
                        <Chip key={event.id} event={event} sub={subs.get(event.calendarId)} />
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---- agenda ----

function AgendaView({ events, subs }: { events: CalendarEvent[]; subs: Map<string, CalendarSub> }) {
  const month = useCalendar((s) => s.month);
  const { from } = visibleRange(month, "agenda");
  // Each event under the day it starts on (or the first day of the range, if it started before).
  const groups = useMemo(() => {
    const map = new Map<string, { day: Date; events: CalendarEvent[] }>();
    for (const event of events) {
      const start = eventRange(event).start;
      const day = start < from ? from : startOfDay(start);
      const key = dayKey(day);
      if (!map.has(key)) map.set(key, { day, events: [] });
      map.get(key)!.events.push(event);
    }
    return [...map.values()].sort((a, b) => a.day.getTime() - b.day.getTime());
  }, [events, from]);
  const today = startOfDay(new Date());

  if (groups.length === 0) {
    return (
      <Empty className="border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <List />
          </EmptyMedia>
          <EmptyTitle>Keine Termine</EmptyTitle>
          <EmptyDescription>In den nächsten drei Monaten ab {formatDayLong(from)} steht nichts an.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-5">
        {groups.map(({ day, events }) => (
          <section key={dayKey(day)} className="flex flex-col gap-1">
            <h3
              className={cn(
                "sticky top-0 z-10 m-0 bg-canvas py-1 text-label font-semibold text-text",
                sameDay(day, today) && "text-primary",
              )}
            >
              {sameDay(day, today) ? "Heute · " : sameDay(day, addDays(today, 1)) ? "Morgen · " : ""}
              {formatDayLong(day)}
            </h3>
            <div className="overflow-hidden rounded-(--radius-panel) border border-line bg-surface">
              {events.map((event) => {
                const sub = subs.get(event.calendarId);
                return (
                  <EventPopover key={event.id} event={event} sub={sub}>
                    <div className="flex cursor-pointer items-stretch gap-3 border-b border-line px-3 py-2 outline-none last:border-b-0 hover:bg-muted focus-visible:bg-muted">
                      <span aria-hidden="true" className="w-1 shrink-0 rounded-full" style={{ background: sub?.color }} />
                      <span className="w-36 shrink-0 pt-px font-mono text-meta text-text-muted tabular-nums">{formatEventTime(event, true)}</span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-body font-medium text-text">{event.title || "(ohne Titel)"}</span>
                        {event.location && <span className="truncate text-meta text-text-muted">{event.location}</span>}
                      </span>
                    </div>
                  </EventPopover>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

// ---- side panel ----

function CalendarRow({ sub }: { sub: CalendarSub }) {
  const refreshing = useCalendar((s) => s.refreshing);
  const status = sub.error
    ? `Fehler: ${sub.error}`
    : sub.fetchedAt
      ? `Zuletzt geladen: ${fullDate(sub.fetchedAt)}`
      : "Noch nicht geladen";
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div className="group flex h-(--tree-row-height) items-center gap-2 pr-1 pl-3 hover:bg-muted" title={`${sub.url}\n${status}`}>
            <Checkbox
              checked={sub.enabled}
              onCheckedChange={() => void toggleCalendar(sub)}
              aria-label={`${sub.name} anzeigen`}
              style={{ "--primary": sub.color, borderColor: sub.color } as React.CSSProperties}
            />
            <span className={cn("min-w-0 flex-1 truncate text-body", sub.enabled ? "text-text" : "text-text-muted")}>{sub.name}</span>
            {sub.error && <AlertTriangle className="size-3.5 shrink-0 text-warning" />}
            <IconButton label="Bearbeiten" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => openCalendarDialog(sub)}>
              <Pencil />
            </IconButton>
          </div>
        }
      />
      <ContextMenuContent className="w-56">
        <ContextMenuItem disabled={refreshing} onClick={() => void refreshCalendars(sub.id)}>
          <RefreshCw /> Jetzt aktualisieren
        </ContextMenuItem>
        <ContextMenuItem onClick={() => openCalendarDialog(sub)}>
          <Pencil /> Bearbeiten
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={() => confirmDeleteCalendar(sub)}>
          <Trash /> Abo entfernen
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function CalendarSidebar({ subs }: { subs: CalendarSub[] }) {
  const errors = subs.filter((s) => s.error);
  return (
    <aside aria-label="Kalender" className="flex w-64 shrink-0 flex-col border-r border-line bg-surface">
      <SectionLabel
        actions={
          <IconButton label="Kalender abonnieren" onClick={() => openCalendarDialog(null)}>
            <Plus />
          </IconButton>
        }
      >
        Kalender
      </SectionLabel>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {subs.length === 0 && (
          <div className="px-3 py-2 text-meta text-text-muted">
            Noch kein Abo.{" "}
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => openCalendarDialog(null)}>
              ICS-Adresse hinzufügen
            </button>
          </div>
        )}
        {subs.map((sub) => (
          <CalendarRow key={sub.id} sub={sub} />
        ))}
      </div>
      {errors.length > 0 && (
        <p className="m-0 flex items-start gap-2 border-t border-line px-3 py-2 text-meta text-text-muted">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
          {errors.length === 1 ? `„${errors[0].name}“ konnte zuletzt nicht geladen werden.` : `${errors.length} Kalender konnten zuletzt nicht geladen werden.`} Angezeigt wird der letzte
          gute Stand.
        </p>
      )}
    </aside>
  );
}

// ---- page ----

function Toolbar() {
  const month = useCalendar((s) => s.month);
  const mode = useCalendar((s) => s.mode);
  const loading = useCalendar((s) => s.loading);
  const refreshing = useCalendar((s) => s.refreshing);
  const modes = [
    { id: "month" as const, label: "Monat", icon: CalendarDays },
    { id: "agenda" as const, label: "Termine", icon: List },
  ];
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
      <Button variant="outline" size="sm" onClick={goToday}>
        Heute
      </Button>
      <IconButton label="Vorheriger Monat" onClick={() => stepMonth(-1)}>
        <ChevronLeft />
      </IconButton>
      <IconButton label="Nächster Monat" onClick={() => stepMonth(1)}>
        <ChevronRight />
      </IconButton>
      <h2 className="m-0 min-w-0 truncate text-title font-semibold text-text capitalize">{formatMonth(month)}</h2>
      {loading && <Loader2 className="size-3.5 animate-spin text-text-muted" />}
      <span className="flex-1" />
      <div className="inline-flex rounded-(--radius-control) border border-line bg-surface-sunken p-0.5">
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setMode(m.id)}
            aria-pressed={mode === m.id}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-[3px] px-3 text-meta text-text-muted outline-none hover:text-text",
              mode === m.id && "bg-surface text-text shadow-sm",
            )}
          >
            <m.icon className="size-3.5" /> {m.label}
          </button>
        ))}
      </div>
      <IconButton label="Alle Kalender aktualisieren" disabled={refreshing} onClick={() => void refreshCalendars()}>
        <RefreshCw className={cn(refreshing && "animate-spin")} />
      </IconButton>
    </div>
  );
}

export function CalendarPage() {
  const subs = useCalendar((s) => s.subs);
  const events = useCalendar((s) => s.events);
  const mode = useCalendar((s) => s.mode);
  const byId = useMemo(() => new Map(subs.map((s) => [s.id, s])), [subs]);

  useEffect(() => {
    void loadCalendars();
  }, []);

  return (
    <>
      <CalendarSidebar subs={subs} />
      <section aria-label="Kalender" className="flex min-w-0 flex-1 flex-col bg-canvas">
        <Toolbar />
        {subs.length === 0 ? (
          <Empty className="border-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarDays />
              </EmptyMedia>
              <EmptyTitle>Noch kein Kalender</EmptyTitle>
              <EmptyDescription>
                Abonniere einen Kalender über seine ICS-Adresse (https:// oder webcal://). Surf Mail lädt ihn alle 30 Minuten neu.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => openCalendarDialog(null)}>
                <Plus /> Kalender abonnieren
              </Button>
            </EmptyContent>
          </Empty>
        ) : mode === "month" ? (
          <MonthView events={events} subs={byId} />
        ) : (
          <AgendaView events={events} subs={byId} />
        )}
      </section>
    </>
  );
}
