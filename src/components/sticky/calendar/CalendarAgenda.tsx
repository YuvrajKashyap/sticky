"use client";

import { AnimatePresence, motion } from "framer-motion";
import { format } from "date-fns";
import { CalendarDays, Check, MapPin, Plus, Repeat2 } from "lucide-react";
import { occurrenceStatus } from "@sticky/domain";
import type { StickyCalendarEvent } from "@/lib/sticky/calendar-events";
import { UNTIMED_MINUTES, bySchedule, clockLabel, dayKey, nowRowIndex, occurrenceTime, timeMinutes, type Occurrence } from "@/lib/sticky/calendar-schedule";
import type { CalendarTaskItem as StickyTask } from "@/lib/sticky/task-filter";
import type { StickyList } from "@/types/sticky";
import { springs } from "../motion";
import { EventStatusGlyph, contentSummary, durationLabel, emptyContent, eventClass, formattedTime, taskStateClass, useCalendarReducedMotion, type CalendarContent } from "./shared";

/** Schedule for one day: the month sidebar and the day briefing. */
type CalendarAgendaProps = {
  content: CalendarContent;
  date: Date;
  tasks: StickyTask[];
  occurrences: Occurrence[];
  listById: Map<string, StickyList>;
  recurringTaskIds: ReadonlySet<string>;
  todayKey: string;
  nowMinutes: number | null;
  onTaskSelect: (taskId: string) => void;
  onEventSelect: (event: StickyCalendarEvent) => void;
  onCreateEvent: () => void;
  onOpenDay?: () => void;
  rich?: boolean;
};

export function CalendarAgenda({
  content,
  date,
  tasks,
  occurrences,
  listById,
  recurringTaskIds,
  todayKey,
  nowMinutes,
  onTaskSelect,
  onEventSelect,
  onCreateEvent,
  onOpenDay,
  rich,
}: CalendarAgendaProps) {
  const reduceMotion = useCalendarReducedMotion();
  const busy = occurrences.reduce(
    (sum, item) => (item.event.allDay || item.event.transparency === "transparent" ? sum : sum + (item.endMin - item.startMin)),
    0,
  );

  // One chronological timeline: events, tasks, and repeats interleaved by time.
  type Row = { key: string; minutes: number; title: string } & ({ kind: "event"; occurrence: Occurrence } | { kind: "task"; task: StickyTask });
  const rows: Row[] = [
    ...occurrences.map((occurrence) => ({
      key: `ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`,
      minutes: occurrence.event.allDay ? -1 : occurrence.startMin,
      title: occurrence.event.title,
      kind: "event" as const,
      occurrence,
    })),
    ...tasks.map((task) => ({ key: `tk-${task.id}`, minutes: timeMinutes(task.dueTime) ?? UNTIMED_MINUTES, title: task.title, kind: "task" as const, task })),
  ].sort(bySchedule);
  const nowIndex = nowRowIndex(rows, nowMinutes);

  return (
    <aside data-spot="" className={`calendar-agenda${rich ? " rich" : ""}`} aria-label={`Schedule for ${format(date, "MMMM d")}`}>
      <header className="calendar-agenda-header">
        <span className="calendar-agenda-date">
          <small>{format(date, "EEE")}</small>
          <strong>{format(date, "d")}</strong>
        </span>
        <div className="calendar-agenda-copy">
          <strong>{dayKey(date) === todayKey ? "Today" : format(date, "MMMM d")}</strong>
          <small>
            {contentSummary(content, occurrences.length, tasks.length)}
            {busy ? ` · ${durationLabel(busy)} busy` : ""}
          </small>
        </div>
        {onOpenDay ? (
          <button type="button" className="calendar-agenda-open" onClick={onOpenDay} aria-label={`Open ${format(date, "MMMM d")} in day view`}>
            Day
          </button>
        ) : null}
        <button type="button" className="calendar-agenda-add" onClick={onCreateEvent} aria-label={`Add event on ${format(date, "MMMM d")}`}>
          <Plus size={15} />
        </button>
      </header>

      <div className="calendar-agenda-list">
        {rows.length ? (
          <ol className="cal-timeline">
            <AnimatePresence mode="popLayout">
              {rows.map((row, index) => {
                const rowMotion = reduceMotion
                  ? {}
                  : {
                      layout: "position" as const,
                      initial: { opacity: 0, x: 10 },
                      animate: { opacity: 1, x: 0 },
                      exit: { opacity: 0, x: -10 },
                      transition: { ...springs.paper, delay: 0.08 + index * 0.05 },
                    };
                const nowMarker =
                  nowIndex === index ? (
                    <span className="cal-timeline-now" aria-hidden="true">
                      <span>Now</span>
                      <i />
                    </span>
                  ) : null;

                if (row.kind === "event") {
                  const { occurrence } = row;
                  const { event } = occurrence;
                  const minutes = occurrence.endMin - occurrence.startMin;
                  return (
                    <motion.li key={row.key} {...rowMotion}>
                      {nowMarker}
                      <button type="button" className={`cal-event cal-event-row ${eventClass(event)}`} data-key={`ev-${event.occurrenceId ?? event.id}`} data-spot="" onClick={() => onEventSelect(event)}>
                        <span className="cal-row-time">
                          <strong>{event.allDay ? "All day" : clockLabel(occurrence.startMin)}</strong>
                          {!event.allDay ? <small>{minutes >= 1440 ? "all day" : durationLabel(minutes)}</small> : null}
                        </span>
                        <i className="cal-row-rail" aria-hidden="true" />
                        <span className="cal-row-copy">
                          <strong>{event.title}</strong>
                          <span className="cal-row-meta">
                            {!event.allDay ? <span>{occurrenceTime(occurrence)}</span> : null}
                            {event.location ? (
                              <span>
                                <MapPin size={10} /> {event.location}
                              </span>
                            ) : null}
                            {rich && event.details ? <em>{event.details}</em> : null}
                          </span>
                        </span>
                        <EventStatusGlyph event={event} />
                      </button>
                    </motion.li>
                  );
                }

                const { task } = row;
                const list = listById.get(task.listId);
                const time = formattedTime(task.dueTime);
                return (
                  <motion.li key={row.key} {...rowMotion}>
                    {nowMarker}
                    <button
                      type="button"
                      className={`calendar-agenda-task cal-task-row color-${listById.get(task.listId)?.color ?? task.color}${taskStateClass(task, todayKey)}`}
                      data-key={`tk-${task.id}`}
                      data-spot=""
                      onClick={() => onTaskSelect(task.id)}
                    >
                      <span className="cal-row-time">
                        <strong>{time ?? "Any time"}</strong>
                        <small>due</small>
                      </span>
                      <i className="cal-row-rail" aria-hidden="true" />
                      <span className="cal-row-copy">
                        <strong>{task.title || "Untitled task"}</strong>{task.parentTitle ? <span className="calendar-parent-context">{task.parentTitle}</span> : null}
                        <span className="cal-row-meta">
                          {list ? <em>{list.name}</em> : null}
                          {recurringTaskIds.has(task.id) ? (
                            <span>
                              <Repeat2 size={10} /> Repeats
                            </span>
                          ) : null}
                          <span>{task.routineId ? occurrenceStatus(task).replaceAll("_", " ") : task.isCompleted ? "Completed" : task.dueTime ? "Scheduled" : "Flexible"}</span>
                        </span>
                      </span>
                      <span className={`cal-task-check${task.isCompleted ? " done" : ""}`} aria-hidden="true">
                        {task.isCompleted ? <Check size={12} /> : null}
                      </span>
                    </button>
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ol>
        ) : (
          <div className="calendar-agenda-empty">
            <CalendarDays size={18} />
            <span>{emptyContent(content)}</span>
            <button type="button" onClick={onCreateEvent}>
              <Plus size={13} /> Reserve time
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
