"use client";

import { useSyncExternalStore } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { format } from "date-fns";
import { occurrenceStatus } from "@sticky/domain";
import type { StickyCalendarEvent } from "@/lib/sticky/calendar-events";
import { timeMinutes } from "@/lib/sticky/calendar-schedule";
import type { CalendarTaskItem as StickyTask } from "@/lib/sticky/task-filter";
import { springs } from "../motion";

export type CalendarContent = "both" | "events" | "tasks";

export const HOUR_PX = 56;
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const EASE = [0.16, 1, 0.3, 1] as const;

const subscribeHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

export function useCalendarReducedMotion() {
  const preference = useReducedMotion();
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);
  // The server cannot read the OS preference. Keep the initial HTML visible
  // and identical during hydration, then respect the preference for later motion.
  return !hydrated || Boolean(preference);
}

export function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function contentSummary(content: CalendarContent, events: number, tasks: number) {
  return [content !== "tasks" ? plural(events, "event") : null, content !== "events" ? plural(tasks, "task") : null]
    .filter(Boolean)
    .join(" · ");
}

export function emptyContent(content: CalendarContent) {
  return content === "events" ? "No events" : content === "tasks" ? "No tasks due" : "Nothing planned";
}

export function formattedTime(value: string | null) {
  const minutes = timeMinutes(value);
  return minutes === null ? value : format(new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60), "h:mm a");
}

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (!hours) return `${mins}m`;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

export function taskStateClass(task: StickyTask, todayKey: string) {
  const missed = task.routineId ? occurrenceStatus(task) === "not_completed" : !task.isCompleted && task.dueDate && task.dueDate < todayKey;
  return `${task.isCompleted ? " completed" : ""}${
    missed ? " overdue" : ""
  }`;
}

export function eventClass(event: StickyCalendarEvent) {
  return `color-${event.color ?? "default"} is-${event.status}${event.transparency === "transparent" ? " is-free" : ""}`;
}

export type SegmentOption<T extends string> = { value: T; label: string; count?: number };

/** Segmented control with a glowing pill that glides between options. */
export function Segmented<T extends string>({
  id,
  options,
  value,
  onChange,
  label,
  className,
}: {
  id: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className: string;
}) {
  const reduceMotion = useCalendarReducedMotion();
  return (
    <div className={`cal-segmented ${className}`} role="group" aria-label={label}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={active ? "active" : ""}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
          >
            {active ? (
              <motion.span
                className="cal-segmented-pill"
                layoutId={`${id}-pill`}
                transition={reduceMotion ? { duration: 0 } : springs.snappy}
                aria-hidden="true"
              />
            ) : null}
            <span className="cal-segmented-label">
              {option.label}
              {option.count !== undefined ? <em>{option.count}</em> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function EventStatusGlyph({ event }: { event: StickyCalendarEvent }) {
  if (event.status === "tentative") return <span className="cal-event-flag">Tentative</span>;
  if (event.status === "cancelled") return <span className="cal-event-flag">Cancelled</span>;
  if (event.transparency === "transparent") return <span className="cal-event-flag">Free</span>;
  return null;
}
