import { addDays, differenceInCalendarDays, format, startOfDay } from "date-fns";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import type { CalendarEventInput, StickyCalendarEvent } from "@/lib/sticky/calendar-events";
import type { StickyColor } from "@/types/sticky";

/* Pure calendar rules: no React, no storage, so every date edge is testable. */

const DAY_MINUTES = 1440;
/** Untimed tasks sit after every timed item of the day. */
export const UNTIMED_MINUTES = DAY_MINUTES + 1;

/** What the event editor holds. `endDate` is always the last day a person sees. */
export type EventDraft = {
  id: string | null;
  timezone: string;
  repeating: boolean;
  version: number | null;
  title: string;
  details: string;
  location: string;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  color: StickyColor | null;
  status: StickyCalendarEvent["status"];
  transparency: StickyCalendarEvent["transparency"];
};

/** One event's presence on one calendar day. */
export type Occurrence = {
  event: StickyCalendarEvent;
  startMin: number;
  endMin: number;
  isStart: boolean;
  isEnd: boolean;
};

export type PlacedOccurrence = Occurrence & { column: number; columns: number };

export type DraftProblem = { field: "title" | "start" | "end"; message: string; nextDayFixes?: boolean };

export function dayKey(date: Date) {
  return format(date, "yyyy-MM-dd");
}

/** Move a yyyy-MM-dd key by whole days, independent of the browser's zone. */
export function shiftDayKey(key: string, days: number) {
  const date = new Date(`${key}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return key;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function timeMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : null;
}

export function clockLabel(minutes: number) {
  const hours = Math.floor(minutes / 60) % 24;
  const mins = minutes % 60;
  return format(new Date(2000, 0, 1, hours, mins), mins ? "h:mm a" : "h a");
}

/* --- Event editor -------------------------------------------------------- */

export function newEventDraft(day: Date, startMinutes: number, timezone: string): EventDraft {
  const endMinutes = startMinutes + 60;
  const clock = (minutes: number) =>
    `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return {
    id: null,
    timezone,
    repeating: false,
    version: null,
    title: "",
    details: "",
    location: "",
    date: dayKey(day),
    endDate: dayKey(endMinutes >= DAY_MINUTES ? addDays(day, 1) : day),
    startTime: clock(startMinutes),
    endTime: clock(endMinutes),
    allDay: false,
    color: null,
    status: "confirmed",
    transparency: "opaque",
  };
}

/**
 * A displayed repeat is virtual, so the draft always edits the saved series
 * anchor rather than the meeting that was clicked.
 */
export function draftFromEvent(event: StickyCalendarEvent, fallbackDay: string): EventDraft {
  const schedule = event.series ?? event;
  const local = (instant: string | null, pattern: string) => (instant ? formatInTimeZone(instant, event.timezone, pattern) : null);
  const date = (event.allDay ? schedule.startDate : local(schedule.startAt, "yyyy-MM-dd")) ?? fallbackDay;
  // All-day events are stored with the day after they finish.
  const lastDay = event.allDay
    ? schedule.endDate ? shiftDayKey(schedule.endDate, -1) : date
    : local(schedule.endAt, "yyyy-MM-dd") ?? date;
  return {
    id: event.id,
    timezone: event.timezone,
    repeating: Boolean(event.recurrence?.length || event.series),
    version: event.version,
    title: event.title,
    details: event.details,
    location: event.location,
    date,
    endDate: lastDay < date ? date : lastDay,
    startTime: local(schedule.startAt, "HH:mm") ?? "09:00",
    endTime: local(schedule.endAt, "HH:mm") ?? "10:00",
    allDay: event.allDay,
    color: event.color,
    status: event.status,
    transparency: event.transparency,
  };
}

/** Moving the start keeps the event the same length, across midnight if needed. */
export function moveDraftStart(draft: EventDraft, patch: { date?: string; startTime?: string }): EventDraft {
  const next = { ...draft, ...patch };
  const wall = (date: string, time: string) => new Date(`${date}T${time}:00Z`).getTime();
  if (draft.allDay) {
    const delta = Math.round((wall(next.date, "00:00") - wall(draft.date, "00:00")) / 86_400_000);
    if (Number.isFinite(delta)) return { ...next, endDate: shiftDayKey(draft.endDate, delta) };
  } else {
    const delta = wall(next.date, next.startTime) - wall(draft.date, draft.startTime);
    const end = wall(draft.endDate, draft.endTime) + delta;
    if (Number.isFinite(end)) {
      const iso = new Date(end).toISOString();
      return { ...next, endDate: iso.slice(0, 10), endTime: iso.slice(11, 16) };
    }
  }
  // A cleared field has no length to keep; never leave the end before the start.
  return next.date && next.endDate < next.date ? { ...next, endDate: next.date } : next;
}

function draftInstant(draft: EventDraft, date: string, time: string) {
  return fromZonedTime(`${date}T${time}:00`, draft.timezone);
}

/** Every reason the draft cannot be saved yet, in form order. */
export function draftProblems(draft: EventDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (!draft.title.trim()) problems.push({ field: "title", message: "Add a title." });
  if (!draft.date || (!draft.allDay && !draft.startTime)) {
    problems.push({ field: "start", message: draft.date ? "Choose a start time." : "Choose a start date." });
  }
  if (!draft.endDate || (!draft.allDay && !draft.endTime)) {
    problems.push({ field: "end", message: draft.endDate ? "Choose an end time." : "Choose an end date." });
  }
  if (problems.some((problem) => problem.field !== "title")) return problems;

  if (draft.endDate < draft.date) {
    problems.push({ field: "end", message: draft.allDay ? "The last day is before the first day." : "The end date is before the start date." });
  } else if (!draft.allDay && draftInstant(draft, draft.endDate, draft.endTime) <= draftInstant(draft, draft.date, draft.startTime)) {
    problems.push({ field: "end", message: "The event ends before it starts. Does it run past midnight?", nextDayFixes: true });
  }
  return problems;
}

export function draftToInput(draft: EventDraft): CalendarEventInput {
  const shared = {
    title: draft.title.trim(),
    details: draft.details,
    location: draft.location,
    timezone: draft.timezone,
    status: draft.status,
    transparency: draft.transparency,
    color: draft.color,
  };
  return draft.allDay
    ? { ...shared, allDay: true, startDate: draft.date, endDate: shiftDayKey(draft.endDate, 1) }
    : {
        ...shared,
        allDay: false,
        startAt: draftInstant(draft, draft.date, draft.startTime).toISOString(),
        endAt: draftInstant(draft, draft.endDate, draft.endTime).toISOString(),
      };
}

/* --- Placing events on days ---------------------------------------------- */

/**
 * Expand events onto the days they touch. Timed events are clamped to each
 * day's 24 hours; all-day events cover every date in their [start, end) range.
 */
export function buildOccurrences(events: StickyCalendarEvent[]) {
  const byDay = new Map<string, Occurrence[]>();
  const push = (key: string, occurrence: Occurrence) => {
    byDay.set(key, [...(byDay.get(key) ?? []), occurrence]);
  };

  for (const event of events) {
    if (event.allDay) {
      if (!event.startDate) continue;
      const start = new Date(`${event.startDate}T12:00:00`);
      const exclusiveEnd = new Date(`${event.endDate ?? event.startDate}T12:00:00`);
      const total = Math.max(1, differenceInCalendarDays(exclusiveEnd, start));
      for (let offset = 0; offset < total; offset += 1) {
        push(dayKey(addDays(start, offset)), {
          event,
          startMin: 0,
          endMin: DAY_MINUTES,
          isStart: offset === 0,
          isEnd: offset === total - 1,
        });
      }
      continue;
    }

    if (!event.startAt || !event.endAt) continue;
    const start = new Date(event.startAt);
    const end = new Date(event.endAt);
    // An event that ends at midnight belongs to the evening before, not the new day.
    const lastMoment = end > start ? new Date(end.getTime() - 1) : start;
    const total = Math.max(1, differenceInCalendarDays(lastMoment, start) + 1);
    for (let offset = 0; offset < total; offset += 1) {
      const isStart = offset === 0;
      const isEnd = offset === total - 1;
      const startMin = isStart ? start.getHours() * 60 + start.getMinutes() : 0;
      const endsAtMidnight = isEnd && differenceInCalendarDays(end, lastMoment) === 1;
      const endMin = !isEnd || endsAtMidnight ? DAY_MINUTES : end.getHours() * 60 + end.getMinutes();
      push(dayKey(addDays(startOfDay(start), offset)), {
        event,
        startMin,
        endMin: Math.min(DAY_MINUTES, Math.max(endMin, startMin + 15)),
        isStart,
        isEnd,
      });
    }
  }

  byDay.forEach((list) =>
    list.sort((a, b) => {
      const allDay = Number(b.event.allDay) - Number(a.event.allDay);
      return allDay || a.startMin - b.startMin || b.endMin - a.endMin || a.event.title.localeCompare(b.event.title);
    }),
  );
  return byDay;
}

/** Side-by-side columns for overlapping timed events (greedy cluster packing). */
export function placeTimed(occurrences: Occurrence[]): PlacedOccurrence[] {
  const timed = occurrences.filter((occurrence) => !occurrence.event.allDay);
  const placed: PlacedOccurrence[] = [];
  let cluster: PlacedOccurrence[] = [];
  let clusterEnd = -1;
  let columnEnds: number[] = [];

  const flush = () => {
    const columns = Math.max(1, columnEnds.length);
    cluster.forEach((item) => {
      item.columns = columns;
    });
    placed.push(...cluster);
    cluster = [];
    columnEnds = [];
  };

  for (const occurrence of timed) {
    if (occurrence.startMin >= clusterEnd && cluster.length) flush();
    let column = columnEnds.findIndex((end) => end <= occurrence.startMin);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(occurrence.endMin);
    } else {
      columnEnds[column] = occurrence.endMin;
    }
    cluster.push({ ...occurrence, column, columns: 1 });
    clusterEnd = Math.max(clusterEnd, occurrence.endMin);
  }
  if (cluster.length) flush();
  return placed;
}

/** The hours an event shows on one day, honest about where a long one really ends. */
export function occurrenceTime({ event, startMin, endMin, isStart, isEnd }: Occurrence) {
  if (event.allDay || (!isStart && !isEnd)) return "All day";
  if (isStart && isEnd) return `${clockLabel(startMin)} – ${clockLabel(endMin)}`;
  if (isEnd) return `Until ${clockLabel(endMin)}`;
  const end = new Date(event.endAt!);
  return `${clockLabel(startMin)} – ${format(end, "EEE")} ${clockLabel(end.getHours() * 60 + end.getMinutes())}`;
}

/* --- Agenda order -------------------------------------------------------- */

/** Pure time order. All-day first, untimed tasks last, repeats mixed in. */
export function bySchedule(a: { minutes: number; title: string }, b: { minutes: number; title: string }) {
  return a.minutes - b.minutes || a.title.localeCompare(b.title);
}

/** Where the "now" line falls: before the first later item, or -1 when nothing follows. */
export function nowRowIndex(rows: Array<{ minutes: number }>, nowMinutes: number | null) {
  if (nowMinutes === null || !rows.some((row) => row.minutes >= 0 && row.minutes < UNTIMED_MINUTES)) return -1;
  return rows.findIndex((row) => row.minutes > nowMinutes);
}
