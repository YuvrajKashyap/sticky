"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import {
  addDays,
  addMonths,
  addWeeks,
  eachDayOfInterval,
  format,
  isSameDay,
  isSameMonth,
  isSameYear,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Plus,
} from "lucide-react";
import { createStickyPlatformClient } from "@/lib/sticky/api-client";
import {
  deleteDemoEvent,
  getDemoEventsSnapshot,
  getServerEventsSnapshot,
  saveDemoEvent,
  subscribeDemoEvents,
  type StickyCalendarEvent,
} from "@/lib/sticky/calendar-events";
import type { CalendarTaskItem as StickyTask } from "@/lib/sticky/task-filter";
import type { AppMode, StickyList } from "@/types/sticky";
import {
  UNTIMED_MINUTES,
  buildOccurrences,
  bySchedule,
  clockLabel,
  dayKey,
  draftFromEvent,
  draftToInput,
  newEventDraft,
  occurrenceTime,
  timeMinutes,
  type EventDraft,
} from "@/lib/sticky/calendar-schedule";
import { CalendarAgenda } from "./calendar/CalendarAgenda";
import { EventEditor } from "./calendar/EventEditor";
import { MiniMonth } from "./calendar/MiniMonth";
import {
  EASE,
  HOUR_PX,
  Segmented,
  WEEKDAYS,
  contentSummary,
  durationLabel,
  eventClass,
  formattedTime,
  taskStateClass,
  useCalendarReducedMotion,
  type CalendarContent,
  type SegmentOption,
} from "./calendar/shared";
import { TimeGrid } from "./calendar/TimeGrid";

/* ------------------------------------------------------------------------
   Types
   ------------------------------------------------------------------------ */

type StickyCalendarProps = {
  tasks: StickyTask[];
  lists: StickyList[];
  recurringTaskIds: ReadonlySet<string>;
  onTaskSelect: (taskId: string, occurrence?: StickyTask) => void;
  mode: AppMode;
  /** Remembered view and filter (from cookies) for a flash-free first paint. */
  initialViewMode?: CalendarViewMode;
  initialContent?: CalendarContent;
};

type CalendarViewMode = "month" | "week" | "day";

/* ------------------------------------------------------------------------
   Constants + helpers
   ------------------------------------------------------------------------ */

const CONTENT_KEY = "sticky-calendar-content";
const VIEW_MODE_KEY = "sticky-calendar-view-mode";
const FIRST_VISIBLE_HOUR = 7;
const MONTH_CELL_CAP = 5;

const VIEW_MODES: Array<{ label: string; value: CalendarViewMode }> = [
  { label: "Month", value: "month" },
  { label: "Week", value: "week" },
  { label: "Day", value: "day" },
];

function readCalendarViewMode(): CalendarViewMode {
  try {
    const value = window.localStorage.getItem(VIEW_MODE_KEY);
    return value === "week" || value === "day" ? value : "month";
  } catch {
    return "month";
  }
}

function readCalendarContent(): CalendarContent {
  try {
    const value = window.localStorage.getItem(CONTENT_KEY);
    return value === "events" || value === "tasks" ? value : "both";
  } catch {
    return "both";
  }
}

function subscribeCalendarContent(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function weekTitle(start: Date, end: Date) {
  if (isSameMonth(start, end)) return `${format(start, "MMM d")} – ${format(end, "d, yyyy")}`;
  if (isSameYear(start, end)) return `${format(start, "MMM d")} – ${format(end, "MMM d, yyyy")}`;
  return `${format(start, "MMM d, yyyy")} – ${format(end, "MMM d, yyyy")}`;
}

/* ------------------------------------------------------------------------
   Calendar
   ------------------------------------------------------------------------ */

export function StickyCalendar({ tasks: currentTasks, lists, recurringTaskIds, onTaskSelect: selectTask, mode, initialViewMode, initialContent }: StickyCalendarProps) {
  const reduceMotion = useCalendarReducedMotion();
  const calendarRef = useRef<HTMLElement>(null);
  const timeGridRef = useRef<HTMLDivElement>(null);
  const linkedKey = useRef<string | null>(null);
  const [today, setToday] = useState(() => new Date());
  const todayKey = dayKey(today);

  const savedViewMode = useSyncExternalStore(subscribeCalendarContent, readCalendarViewMode, () => initialViewMode ?? ("month" as const));
  const [viewChoice, setViewMode] = useState<CalendarViewMode | null>(null);
  const viewMode = viewChoice ?? savedViewMode;
  const savedContent = useSyncExternalStore(subscribeCalendarContent, readCalendarContent, () => initialContent ?? ("both" as const));
  const [contentChoice, setContentChoice] = useState<CalendarContent | null>(null);
  const content = contentChoice ?? savedContent;

  useEffect(() => {
    try {
      document.cookie = `sticky.calview=${viewMode}; path=/; max-age=31536000; samesite=lax`;
      document.cookie = `sticky.calcontent=${content}; path=/; max-age=31536000; samesite=lax`;
    } catch {
      /* Cookies disabled: localStorage still restores the view after mount. */
    }
  }, [viewMode, content]);
  const showTasks = content !== "events";
  const showEvents = content !== "tasks";

  const [anchorDate, setAnchorDate] = useState(today);
  const [selectedDate, setSelectedDate] = useState(today);
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [eventMessage, setEventMessage] = useState<string | null>(null);
  const [eventError, setEventError] = useState<string | null>(null);
  // Browsing the mini month lasts until another day is selected.
  const [browsed, setBrowsed] = useState<{ from: string; month: Date } | null>(null);
  const [nowMinutes, setNowMinutes] = useState<number | null>(null);

  const client = useMemo(() => (mode === "supabase" ? createStickyPlatformClient() : null), [mode]);
  const queryClient = useQueryClient();

  const monthStart = startOfMonth(anchorDate);
  const calendarStart = startOfWeek(monthStart);
  const monthDays = eachDayOfInterval({ start: calendarStart, end: addDays(calendarStart, 41) });
  const weekStart = startOfWeek(anchorDate);
  const weekDays = eachDayOfInterval({ start: weekStart, end: addDays(weekStart, 6) });
  const weekEnd = weekDays[6];
  const listById = useMemo(() => new Map(lists.map((list) => [list.id, list])), [lists]);

  const visibleStart = viewMode === "month" ? calendarStart : viewMode === "week" ? weekStart : startOfDay(selectedDate);
  const visibleEnd =
    viewMode === "month" ? addDays(calendarStart, 42) : viewMode === "week" ? addDays(weekStart, 7) : addDays(startOfDay(selectedDate), 1);
  const visibleRange = { from: visibleStart.toISOString(), to: visibleEnd.toISOString() };

  // Live clock for the "now" line. At midnight it also moves "today" forward,
  // along with the selection when that was still resting on the old today.
  const clockDay = useRef(todayKey);
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      window.clearTimeout(timer);
      const now = new Date();
      const previous = clockDay.current;
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
      if (dayKey(now) !== previous) {
        clockDay.current = dayKey(now);
        const follow = (date: Date) => (dayKey(date) === previous ? now : date);
        setToday(now);
        setSelectedDate(follow);
        setAnchorDate(follow);
      }
      timer = window.setTimeout(tick, 60_050 - (now.getTime() % 60_000));
    };
    // Timers pause while the laptop sleeps or the tab is hidden.
    const wake = () => {
      if (document.visibilityState === "visible") tick();
    };
    timer = window.setTimeout(tick, 0);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);

  /* --- Event source: Supabase in the real app, local store in demo ------- */

  const eventsQuery = useQuery({
    queryKey: ["sticky-calendar-events", visibleRange.from, visibleRange.to],
    enabled: Boolean(client),
    queryFn: () =>
      client!.request<{ events: StickyCalendarEvent[] }>(
        `/api/v1/calendar-events?from=${encodeURIComponent(visibleRange.from)}&to=${encodeURIComponent(visibleRange.to)}`,
      ),
  });
  const demoEvents = useSyncExternalStore(subscribeDemoEvents, getDemoEventsSnapshot, getServerEventsSnapshot);
  const serverEvents = eventsQuery.data?.events;
  const allEvents = useMemo(() => (client ? serverEvents ?? [] : demoEvents), [client, serverEvents, demoEvents]);
  const events = useMemo(() => (showEvents ? allEvents : []), [allEvents, showEvents]);

  const saveEvent = useMutation({
    mutationFn: async (draft: EventDraft) => {
      const schedule = draftToInput(draft);
      if (!client) {
        saveDemoEvent(schedule, draft.id && draft.version ? { id: draft.id, version: draft.version } : undefined);
        return;
      }
      if (draft.id && draft.version) {
        return client.request(`/api/v1/calendar-events/${draft.id}`, {
          method: "PATCH",
          body: JSON.stringify({ version: draft.version, ...schedule }),
        });
      }
      return client.request("/api/v1/calendar-events", { method: "POST", body: JSON.stringify(schedule) });
    },
    onMutate: () => setEventError(null),
    onSuccess: (_result, draft) => {
      setEventDraft((current) => (current?.id === draft.id ? null : current));
      setEventMessage("Event saved.");
      void queryClient.invalidateQueries({ queryKey: ["sticky-calendar-events"] });
    },
    onError: (error) => setEventError(error.message),
  });

  const deleteEvent = useMutation({
    mutationFn: async (draft: EventDraft) => {
      if (!draft.id) return;
      if (!client) {
        deleteDemoEvent(draft.id);
        return;
      }
      return client.request(`/api/v1/calendar-events/${draft.id}`, {
        method: "DELETE",
        body: JSON.stringify({ confirmation: { confirmed: true, summary: `delete ${draft.id}` } }),
      });
    },
    onMutate: () => setEventError(null),
    onSuccess: (_result, draft) => {
      setEventDraft((current) => (current?.id === draft.id ? null : current));
      setEventMessage("Event deleted.");
      void queryClient.invalidateQueries({ queryKey: ["sticky-calendar-events"] });
    },
    onError: (error) => setEventError(error.message),
  });

  /* --- Derived data -------------------------------------------------------- */

  const routineFrom = dayKey(visibleStart), routineThrough = dayKey(visibleEnd);
  const routineQuery = useQuery({
    queryKey: ["sticky-calendar-routines", routineFrom, routineThrough],
    enabled: Boolean(client),
    queryFn: () => client!.request<{ tasks: StickyTask[] }>(`/api/v1/routine-occurrences?from=${routineFrom}&through=${routineThrough}`),
    refetchOnWindowFocus: "always",
  });
  const tasks = useMemo(() => {
    const listIds = new Set(lists.map(list => list.id));
    const merged = new Map(currentTasks.map(task => [task.id, task]));
    for (const task of routineQuery.data?.tasks ?? []) {
      if (listIds.has(task.listId) && (!merged.has(task.id) || (task.version ?? 0) > (merged.get(task.id)!.version ?? 0))) merged.set(task.id, task);
    }
    return [...merged.values()];
  }, [currentTasks, lists, routineQuery.data]);
  const onTaskSelect = (id: string) => selectTask(id, tasks.find(task => task.id === id));

  const visibleTasks = useMemo(() => (showTasks ? tasks : []), [showTasks, tasks]);

  const tasksByDate = useMemo(() => {
    const grouped = new Map<string, StickyTask[]>();
    for (const task of visibleTasks) {
      if (!task.dueDate) continue;
      const key = task.dueDate.slice(0, 10);
      grouped.set(key, [...(grouped.get(key) ?? []), task]);
    }
    grouped.forEach((list) =>
      list.sort((a, b) =>
        bySchedule({ minutes: timeMinutes(a.dueTime) ?? UNTIMED_MINUTES, title: a.title }, { minutes: timeMinutes(b.dueTime) ?? UNTIMED_MINUTES, title: b.title }),
      ),
    );
    return grouped;
  }, [visibleTasks]);

  const occurrencesByDate = useMemo(() => buildOccurrences(events), [events]);

  // Day view only loads one day, so its mini month fetches its own dots.
  const miniMonth = browsed?.from === dayKey(selectedDate) ? browsed.month : startOfMonth(selectedDate);
  const miniStart = startOfWeek(miniMonth);
  const miniRange = { from: miniStart.toISOString(), to: addDays(miniStart, 42).toISOString() };
  const miniQuery = useQuery({
    queryKey: ["sticky-calendar-events", miniRange.from, miniRange.to],
    enabled: Boolean(client) && viewMode === "day" && showEvents,
    queryFn: () =>
      client!.request<{ events: StickyCalendarEvent[] }>(
        `/api/v1/calendar-events?from=${encodeURIComponent(miniRange.from)}&to=${encodeURIComponent(miniRange.to)}`,
      ),
  });
  const miniEvents = miniQuery.data?.events;
  const miniOccurrences = useMemo(
    () => (client && showEvents && miniEvents ? buildOccurrences(miniEvents) : occurrencesByDate),
    [client, miniEvents, occurrencesByDate, showEvents],
  );

  // Time grids open scrolled to the working day, not midnight.
  useEffect(() => {
    if (viewMode === "month") return;
    const node = timeGridRef.current;
    if (!node) return;
    const days = viewMode === "week" ? weekDays : [selectedDate];
    let earliest = FIRST_VISIBLE_HOUR * 60;
    days.forEach((day) => {
      (occurrencesByDate.get(dayKey(day)) ?? []).forEach((occurrence) => {
        if (!occurrence.event.allDay) earliest = Math.min(earliest, occurrence.startMin);
      });
    });
    node.scrollTop = Math.max(0, ((earliest - 20) / 60) * HOUR_PX);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, selectedDate, anchorDate]);

  const selectedDateKey = dayKey(selectedDate);
  const selectedTasks = tasksByDate.get(selectedDateKey) ?? [];
  const selectedOccurrences = occurrencesByDate.get(selectedDateKey) ?? [];
  const monthKey = format(monthStart, "yyyy-MM");
  const weekStartKey = dayKey(weekStart);
  const weekEndKey = dayKey(weekEnd);

  const inPeriod = (key: string) =>
    viewMode === "month" ? key.startsWith(monthKey) : viewMode === "week" ? key >= weekStartKey && key <= weekEndKey : key === selectedDateKey;

  const periodTaskCount = useMemo(
    () => [...tasksByDate].reduce((sum, [key, list]) => (inPeriod(key) ? sum + list.length : sum), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasksByDate, viewMode, monthKey, weekStartKey, weekEndKey, selectedDateKey],
  );
  const periodEventCount = useMemo(
    () => new Set([...occurrencesByDate].flatMap(([key, list]) => (inPeriod(key) ? list.map((item) => item.event.occurrenceId ?? item.event.id) : []))).size,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [occurrencesByDate, viewMode, monthKey, weekStartKey, weekEndKey, selectedDateKey],
  );
  // Counts for the filter segments always reflect the full visible range,
  // regardless of which class is currently shown.
  const rangeEventTotal = useMemo(
    () => new Set([...buildOccurrences(allEvents)].flatMap(([key, list]) => (inPeriod(key) ? list.map((item) => item.event.occurrenceId ?? item.event.id) : []))).size,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allEvents, viewMode, monthKey, weekStartKey, weekEndKey, selectedDateKey],
  );
  const rangeTaskTotal = useMemo(
    () => tasks.filter((task) => task.dueDate && inPeriod(task.dueDate.slice(0, 10))).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, viewMode, monthKey, weekStartKey, weekEndKey, selectedDateKey],
  );
  // A missed repeat stays in its history; it is not something still owed.
  const overdueCount = visibleTasks.filter((task) => !task.routineId && !task.isCompleted && task.dueDate && task.dueDate < todayKey).length;
  const busyMinutes = useMemo(
    () =>
      [...occurrencesByDate].reduce(
        (sum, [key, list]) =>
          inPeriod(key)
            ? sum + list.reduce((acc, item) => (item.event.allDay || item.event.transparency === "transparent" ? acc : acc + (item.endMin - item.startMin)), 0)
            : sum,
        0,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [occurrencesByDate, viewMode, monthKey, weekStartKey, weekEndKey, selectedDateKey],
  );

  const rangeTitle =
    viewMode === "month" ? format(monthStart, "MMMM yyyy") : viewMode === "week" ? weekTitle(weekStart, weekEnd) : format(selectedDate, "EEEE, MMMM d");
  // Editorial title: the month or weekday in roman, the year or date in italic.
  const rangeTitleNode =
    viewMode === "month" ? (
      <>
        {format(monthStart, "MMMM")} <em>{format(monthStart, "yyyy")}</em>
      </>
    ) : viewMode === "week" ? (
      <>
        {weekTitle(weekStart, weekEnd).replace(/,\s*\d{4}$/, "")}, <em>{format(weekEnd, "yyyy")}</em>
      </>
    ) : (
      <>
        {format(selectedDate, "EEEE")} <em>{format(selectedDate, "MMM d")}</em>
      </>
    );
  const periodLabel = viewMode === "month" ? "this month" : viewMode === "week" ? "this week" : selectedDateKey === todayKey ? "today" : `on ${format(selectedDate, "MMM d")}`;

  /* --- Actions --------------------------------------------------------------- */

  function changeContent(next: CalendarContent) {
    setContentChoice(next);
    try {
      window.localStorage.setItem(CONTENT_KEY, next);
    } catch {
      /* Filtering still works when storage is unavailable. */
    }
  }

  function selectMonthDate(day: Date) {
    setSelectedDate(day);
    if (!isSameMonth(day, monthStart)) setAnchorDate(day);
    if (window.matchMedia("(max-width: 860px) and (orientation: portrait)").matches) {
      requestAnimationFrame(() => {
        const calendar = calendarRef.current;
        const agenda = calendar?.querySelector<HTMLElement>(".calendar-agenda");
        if (calendar && agenda) {
          const bounds = calendar.getBoundingClientRect();
          const scale = bounds.width / calendar.offsetWidth || 1;
          calendar.scrollTo({
            top: calendar.scrollTop + (agenda.getBoundingClientRect().top - bounds.top) / scale - 12,
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
          });
        }
      });
    }
  }

  function openDay(day: Date) {
    setSelectedDate(day);
    setAnchorDate(day);
    setViewMode("day");
  }

  function changeView(nextView: CalendarViewMode) {
    setViewMode(nextView);
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, nextView);
    } catch {
      /* View switching still works when storage is unavailable. */
    }
    setAnchorDate(selectedDate);
  }

  function shiftRange(direction: -1 | 1) {
    if (viewMode === "month") {
      const nextDate = addMonths(monthStart, direction);
      setAnchorDate(nextDate);
      setSelectedDate(startOfMonth(nextDate));
      return;
    }
    const nextDate = viewMode === "week" ? addWeeks(selectedDate, direction) : addDays(selectedDate, direction);
    setAnchorDate(nextDate);
    setSelectedDate(nextDate);
  }

  function showToday() {
    const nextToday = new Date();
    setAnchorDate(nextToday);
    setSelectedDate(nextToday);
  }

  function openDraft(draft: EventDraft) {
    setEventMessage(null);
    setEventError(null);
    setEventDraft(draft);
  }

  function createEventFor(day = selectedDate, startMinutes = 9 * 60) {
    openDraft(newEventDraft(day, startMinutes, Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago"));
  }

  function editEvent(event: StickyCalendarEvent) {
    openDraft(draftFromEvent(event, selectedDateKey));
  }

  /* --- Render ------------------------------------------------------------------ */

  const contentOptions: SegmentOption<CalendarContent>[] = [
    { value: "both", label: "All", count: rangeEventTotal + rangeTaskTotal },
    { value: "events", label: "Events", count: rangeEventTotal },
    { value: "tasks", label: "Tasks", count: rangeTaskTotal },
  ];

  const itemMotion = reduceMotion
    ? {}
    : {
        layout: true as const,
        initial: { opacity: 0, clipPath: "inset(0 100% 0 0 round 6px)" },
        animate: { opacity: 1, clipPath: "inset(0 0% 0 0 round 6px)" },
        exit: { opacity: 0, height: 0, marginTop: -3, transition: { duration: 0.22, ease: EASE } },
        transition: { duration: 0.55, ease: EASE },
      };

  // Keyboard: t today · arrows move · m/w/d views.
  // N belongs to the workspace (new task), so the calendar leaves it alone.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], dialog[open]')) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      switch (event.key) {
        case "t": showToday(); break;
        case "ArrowLeft": shiftRange(-1); break;
        case "ArrowRight": shiftRange(1); break;
        case "m": changeView("month"); break;
        case "w": changeView("week"); break;
        case "d": changeView("day"); break;
        default: return;
      }
      event.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  /** Persistent cursor spotlight on any [data-spot] object under the pointer. */
  function handleSpotlight(event: React.PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse") return;
    // An event inside a cell inside a panel: each layer holds its own light.
    let target = (event.target as HTMLElement).closest<HTMLElement>("[data-spot]");
    while (target) {
      const bounds = target.getBoundingClientRect();
      target.style.setProperty("--mx", `${(((event.clientX - bounds.left) / bounds.width) * 100).toFixed(1)}%`);
      target.style.setProperty("--my", `${(((event.clientY - bounds.top) / bounds.height) * 100).toFixed(1)}%`);
      target = target.parentElement?.closest<HTMLElement>("[data-spot]") ?? null;
    }
  }

  /** Hovering an object lights every other rendering of the same thing. */
  function handleLinkOver(event: React.PointerEvent<HTMLElement>) {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-key]");
    const key = target?.dataset.key;
    const root = calendarRef.current;
    if (!root) return;
    if (linkedKey.current && linkedKey.current !== key) {
      root.querySelectorAll<HTMLElement>(`[data-key="${linkedKey.current}"]`).forEach((node) => node.classList.remove("is-linked"));
      linkedKey.current = null;
    }
    if (key && key !== linkedKey.current) {
      linkedKey.current = key;
      root.querySelectorAll<HTMLElement>(`[data-key="${key}"]`).forEach((node) => node.classList.add("is-linked"));
    }
  }

  function handleLinkOut(event: React.PointerEvent<HTMLElement>) {
    const next = event.relatedTarget as HTMLElement | null;
    if (next && next.closest?.("[data-key]")?.getAttribute("data-key") === linkedKey.current) return;
    const root = calendarRef.current;
    if (!root || !linkedKey.current) return;
    root.querySelectorAll<HTMLElement>(`[data-key="${linkedKey.current}"]`).forEach((node) => node.classList.remove("is-linked"));
    linkedKey.current = null;
  }

  // While the editor is open its own problems are shown inside it.
  const statusText = eventMessage ?? (eventDraft ? null : eventError) ?? (showEvents ? eventsQuery.error?.message : null);

  return (
    <LayoutGroup id="sticky-calendar">
      <section
        ref={calendarRef}
        className={`calendar-view calendar-mode-${viewMode} content-${content}`}
        aria-label="Workspace calendar"
        onPointerMove={handleSpotlight}
        onPointerOver={handleLinkOver}
        onPointerOut={handleLinkOut}
      >
        {routineQuery.isError ? <p role="alert">Routine history could not load. <button type="button" onClick={() => void routineQuery.refetch()}>Retry</button></p> : null}
        <header className="calendar-header">
          <div className="calendar-heading">
            <span className="calendar-heading-icon" aria-hidden="true">
              <CalendarDays size={18} />
            </span>
            <div className="calendar-heading-copy">
              <p>Workspace calendar</p>
              <AnimatePresence mode="wait" initial={false}>
                <motion.h2
                  key={rangeTitle}
                  className="calendar-month-title"
                  aria-live="polite"
                  initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduceMotion ? undefined : { opacity: 0, y: -8 }}
                  transition={{ duration: 0.22, ease: EASE }}
                >
                  {rangeTitleNode}
                </motion.h2>
              </AnimatePresence>
            </div>
          </div>

          <Segmented
            id="cal-view"
            className="calendar-view-switcher"
            label="Calendar view"
            options={VIEW_MODES}
            value={viewMode}
            onChange={changeView}
          />

          <Segmented
            id="cal-content"
            className="calendar-content-filter"
            label="Calendar content"
            options={contentOptions}
            value={content}
            onChange={changeContent}
          />

          <ul className="calendar-summary" aria-label="Calendar summary">
            {showEvents ? (
              <li>
                <strong>{periodEventCount}</strong> {periodEventCount === 1 ? "event" : "events"} {periodLabel}
              </li>
            ) : null}
            {showEvents && busyMinutes > 0 ? (
              <li>
                <strong>{durationLabel(busyMinutes)}</strong> busy
              </li>
            ) : null}
            {showTasks ? (
              <li>
                <strong>{periodTaskCount}</strong> {periodTaskCount === 1 ? "task" : "tasks"} {showEvents ? "due" : periodLabel}
              </li>
            ) : null}
            {showTasks && overdueCount > 0 ? (
              <li className="has-overdue">
                <strong>{overdueCount}</strong> overdue
              </li>
            ) : null}
          </ul>

          <div className="calendar-controls">
            <button type="button" onClick={() => createEventFor()} className="calendar-add-event">
              <Plus size={15} /> <span>Event</span>
            </button>
            <button type="button" onClick={() => shiftRange(-1)} className="calendar-nav-btn" aria-label={`Previous ${viewMode}`}>
              <ChevronLeft size={18} />
            </button>
            <button type="button" onClick={showToday} className="calendar-today-btn">
              Today
            </button>
            <button type="button" onClick={() => shiftRange(1)} className="calendar-nav-btn" aria-label={`Next ${viewMode}`}>
              <ChevronRight size={18} />
            </button>
          </div>
        </header>

        <AnimatePresence initial={false}>
          {statusText ? (
            <motion.p
              key="status"
              className="calendar-status"
              role="status"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: EASE }}
            >
              {statusText}
            </motion.p>
          ) : null}
        </AnimatePresence>

        {/* ---------------------------------------------------------- Month */}
        {viewMode === "month" ? (
          <div className="calendar-layout">
            <div className="calendar-month">
              <div className="calendar-grid-header" aria-hidden="true">
                {WEEKDAYS.map((day) => (
                  <div key={day} className="calendar-day-name">
                    {day}
                  </div>
                ))}
              </div>

              <div className="calendar-grid">
                {monthDays.map((day, cellIndex) => {
                  const key = dayKey(day);
                  const weekend = day.getDay() === 0 || day.getDay() === 6;
                  const dayTasks = tasksByDate.get(key) ?? [];
                  const dayOccurrences = occurrencesByDate.get(key) ?? [];
                  const eventSlots = Math.min(dayOccurrences.length, dayTasks.length ? MONTH_CELL_CAP - 1 : MONTH_CELL_CAP);
                  const shownOccurrences = dayOccurrences.slice(0, eventSlots);
                  const shownTasks = dayTasks.slice(0, Math.max(0, MONTH_CELL_CAP - shownOccurrences.length));
                  const hidden = dayOccurrences.length + dayTasks.length - shownOccurrences.length - shownTasks.length;
                  const isCurrentMonth = isSameMonth(day, monthStart);
                  const selected = isSameDay(day, selectedDate);
                  const total = dayOccurrences.length + dayTasks.length;

                  return (
                    <article
                      key={key}
                      className={`calendar-cell${!isCurrentMonth ? " out-of-month" : ""}${key === todayKey ? " today" : ""}${selected ? " selected" : ""}${weekend ? " weekend" : ""}`}
                      style={{ "--cell-i": (cellIndex % 7) + Math.floor(cellIndex / 7) } as React.CSSProperties}
                      data-spot=""
                      aria-label={`${format(day, "EEEE, MMMM d")}, ${contentSummary(content, dayOccurrences.length, dayTasks.length)}`}
                    >
                      <button
                        type="button"
                        className="calendar-cell-header"
                        onClick={() => selectMonthDate(day)}
                        onDoubleClick={() => openDay(day)}
                        aria-label={`Show ${format(day, "MMMM d")}`}
                        aria-pressed={selected}
                      >
                        <span className="calendar-day-number">{format(day, "d")}</span>
                        {total ? <span className="calendar-day-count">{total}</span> : null}
                      </button>

                      <div className="calendar-cell-tasks">
                        <AnimatePresence mode="popLayout">
                          {shownOccurrences.map((occurrence) => (
                            <motion.button
                              key={`ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`}
                              type="button"
                              className={`cal-event cal-event-bar ${eventClass(occurrence.event)}${occurrence.isStart ? "" : " continues-before"}${occurrence.isEnd ? "" : " continues-after"}`}
                              data-key={`ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`}
                              data-spot=""
                              onClick={() => editEvent(occurrence.event)}
                              title={`${occurrenceTime(occurrence)} · ${occurrence.event.title}`}
                              {...itemMotion}
                            >
                              {!occurrence.event.allDay && occurrence.isStart ? (
                                <span className="cal-event-time">{clockLabel(occurrence.startMin)}</span>
                              ) : null}
                              <strong>{occurrence.event.title}</strong>
                            </motion.button>
                          ))}
                          {shownTasks.map((task) => {
                            const time = formattedTime(task.dueTime);
                            const list = listById.get(task.listId);
                            return (
                              <motion.button
                                key={`tk-${task.id}`}
                                type="button"
                                className={`calendar-task color-${listById.get(task.listId)?.color ?? task.color}${taskStateClass(task, todayKey)}`}
                                data-key={`tk-${task.id}`}
                                data-spot=""
                                onClick={() => onTaskSelect(task.id)}
                                title={`${task.title || "Untitled task"}${list ? ` · ${list.name}` : ""}`}
                                {...itemMotion}
                              >
                                <i aria-hidden="true" />
                                {time ? <span className="calendar-task-time">{time}</span> : null}
                                <span className="calendar-task-title">{task.title || "Untitled"}{task.parentTitle ? <small className="calendar-parent-context"> · {task.parentTitle}</small> : null}</span>
                                {task.isCompleted ? <Check size={11} aria-hidden="true" /> : null}
                              </motion.button>
                            );
                          })}
                        </AnimatePresence>
                        {hidden > 0 ? (
                          <button type="button" className="calendar-more" onClick={() => selectMonthDate(day)}>
                            +{hidden} more
                          </button>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            <CalendarAgenda
              date={selectedDate}
              content={content}
              tasks={selectedTasks}
              occurrences={selectedOccurrences}
              listById={listById}
              recurringTaskIds={recurringTaskIds}
              todayKey={todayKey}
              nowMinutes={selectedDateKey === todayKey ? nowMinutes : null}
              onTaskSelect={onTaskSelect}
              onEventSelect={editEvent}
              onCreateEvent={() => createEventFor(selectedDate)}
              onOpenDay={() => openDay(selectedDate)}
            />
          </div>
        ) : null}

        {/* ------------------------------------------------------ Week / Day */}
        {viewMode !== "month" ? (
          <div
            className={viewMode === "week" ? "calendar-week-view" : "calendar-day-view"}
            role="region"
            aria-label={`${viewMode === "week" ? "Week" : "Day"} view for ${rangeTitle}`}
          >
            <TimeGrid
              days={viewMode === "week" ? weekDays : [selectedDate]}
              occurrencesByDate={occurrencesByDate}
              tasksByDate={tasksByDate}
              listById={listById}
              selectedDate={selectedDate}
              todayKey={todayKey}
              nowMinutes={nowMinutes}
              scrollRef={timeGridRef}
              onTaskSelect={onTaskSelect}
              onEventSelect={editEvent}
              onCreateAt={(day, minutes) => createEventFor(day, minutes)}
              onDayHeader={viewMode === "week" ? openDay : undefined}
            />
            {viewMode === "day" ? (
              <div className="cal-day-side">
                <MiniMonth
                  selected={selectedDate}
                  shown={miniMonth}
                  todayKey={todayKey}
                  onBrowse={(month) => setBrowsed({ from: selectedDateKey, month })}
                  occurrencesByDate={miniOccurrences}
                  tasksByDate={tasksByDate}
                  onSelect={(day) => {
                    setSelectedDate(day);
                    setAnchorDate(day);
                  }}
                />
                <CalendarAgenda
                  date={selectedDate}
                  content={content}
                  tasks={selectedTasks}
                  occurrences={selectedOccurrences}
                  listById={listById}
                  recurringTaskIds={recurringTaskIds}
                  todayKey={todayKey}
              nowMinutes={selectedDateKey === todayKey ? nowMinutes : null}
                  onTaskSelect={onTaskSelect}
                  onEventSelect={editEvent}
                  onCreateEvent={() => createEventFor(selectedDate)}
                  rich
                />
              </div>
            ) : null}
          </div>
        ) : null}

        <AnimatePresence>
          {eventDraft ? (
            <EventEditor
              key="editor"
              draft={eventDraft}
              error={eventError}
              onChange={setEventDraft}
              onClose={() => setEventDraft(null)}
              onSave={() => saveEvent.mutate(eventDraft)}
              onDelete={() => deleteEvent.mutate(eventDraft)}
              saving={saveEvent.isPending}
              deleting={deleteEvent.isPending}
            />
          ) : null}
        </AnimatePresence>
      </section>
    </LayoutGroup>
  );
}
