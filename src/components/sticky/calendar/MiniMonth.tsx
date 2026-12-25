"use client";

import { addDays, addMonths, eachDayOfInterval, format, isSameDay, isSameMonth, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { dayKey, type Occurrence } from "@/lib/sticky/calendar-schedule";
import type { CalendarTaskItem as StickyTask } from "@/lib/sticky/task-filter";
import { WEEKDAYS } from "./shared";

/** Day view navigator. */
export function MiniMonth({
  selected,
  shown,
  todayKey,
  occurrencesByDate,
  tasksByDate,
  onSelect,
  onBrowse,
}: {
  selected: Date;
  /** First day of the month on display; may differ from the selected month. */
  shown: Date;
  todayKey: string;
  occurrencesByDate: Map<string, Occurrence[]>;
  tasksByDate: Map<string, StickyTask[]>;
  onSelect: (day: Date) => void;
  onBrowse: (month: Date) => void;
}) {
  const gridStart = startOfWeek(shown);
  const days = eachDayOfInterval({ start: gridStart, end: addDays(gridStart, 41) });

  return (
    <div data-spot="" className="cal-mini" role="group" aria-label="Mini month">
      <div className="cal-mini-head">
        <strong aria-live="polite">{format(shown, shown.getFullYear() === selected.getFullYear() ? "MMMM" : "MMMM yyyy")}</strong>
        <span>
          <button type="button" aria-label="Previous month" onClick={() => onBrowse(addMonths(shown, -1))}>
            <ChevronLeft size={14} />
          </button>
          <button type="button" aria-label="Next month" onClick={() => onBrowse(addMonths(shown, 1))}>
            <ChevronRight size={14} />
          </button>
        </span>
      </div>
      <div className="cal-mini-grid">
        {WEEKDAYS.map((day) => (
          <i key={day}>{day[0]}</i>
        ))}
        {days.map((day) => {
          const key = dayKey(day);
          const eventColors = Array.from(new Set((occurrencesByDate.get(key) ?? []).map((item) => item.event.color ?? "azure"))).slice(0, 3);
          const hasTasks = (tasksByDate.get(key) ?? []).length > 0;
          return (
            <button
              key={key}
              type="button"
              className={`cal-mini-day${isSameMonth(day, shown) ? "" : " muted"}${key === todayKey ? " today" : ""}${isSameDay(day, selected) ? " selected" : ""}`}
              aria-label={format(day, "EEEE, MMMM d")}
              aria-pressed={isSameDay(day, selected)}
              onClick={() => onSelect(day)}
            >
              {format(day, "d")}
              {eventColors.length || hasTasks ? (
                <span className="cal-mini-dots" aria-hidden="true">
                  {eventColors.map((color) => (
                    <i key={color} style={{ "--dot": `var(--${color}-edge)` } as React.CSSProperties} />
                  ))}
                  {hasTasks ? <i /> : null}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
