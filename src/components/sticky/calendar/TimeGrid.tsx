"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { format, isSameDay } from "date-fns";
import { Check, Clock3, MapPin } from "lucide-react";
import type { StickyCalendarEvent } from "@/lib/sticky/calendar-events";
import { clockLabel, dayKey, occurrenceTime, placeTimed, timeMinutes, type Occurrence } from "@/lib/sticky/calendar-schedule";
import type { CalendarTaskItem as StickyTask } from "@/lib/sticky/task-filter";
import type { StickyList } from "@/types/sticky";
import { springs } from "../motion";
import { EASE, EventStatusGlyph, HOUR_PX, eventClass, formattedTime, taskStateClass, useCalendarReducedMotion } from "./shared";

/** Hour lanes shared by the week and day views. */
type TimeGridProps = {
  days: Date[];
  occurrencesByDate: Map<string, Occurrence[]>;
  tasksByDate: Map<string, StickyTask[]>;
  listById: Map<string, StickyList>;
  selectedDate: Date;
  todayKey: string;
  nowMinutes: number | null;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onTaskSelect: (taskId: string) => void;
  onEventSelect: (event: StickyCalendarEvent) => void;
  onCreateAt: (day: Date, minutes: number) => void;
  onDayHeader?: (day: Date) => void;
};

export function TimeGrid({
  days,
  occurrencesByDate,
  tasksByDate,
  listById,
  selectedDate,
  todayKey,
  nowMinutes,
  scrollRef,
  onTaskSelect,
  onEventSelect,
  onCreateAt,
  onDayHeader,
}: TimeGridProps) {
  const reduceMotion = useCalendarReducedMotion();
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  // A 30-minute ghost slot follows the pointer across empty lane space.
  const [ghost, setGhost] = useState<{ key: string; minutes: number } | null>(null);
  const columns = days.map((day) => {
    const key = dayKey(day);
    const occurrences = occurrencesByDate.get(key) ?? [];
    const tasks = tasksByDate.get(key) ?? [];
    return {
      day,
      key,
      allDay: occurrences.filter((occurrence) => occurrence.event.allDay),
      timed: placeTimed(occurrences),
      timedTasks: tasks.filter((task) => timeMinutes(task.dueTime) !== null),
      floatingTasks: tasks.filter((task) => timeMinutes(task.dueTime) === null),
    };
  });
  const hasAllDayRow = columns.some((column) => column.allDay.length || column.floatingTasks.length);

  function handleLaneClick(day: Date, event: React.MouseEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const minutes = Math.floor(((event.clientY - bounds.top) / HOUR_PX) * 60);
    onCreateAt(day, Math.max(0, Math.min(23 * 60, Math.round(minutes / 15) * 15)));
  }

  function handleLaneHover(key: string, event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "mouse") return;
    if (event.target !== event.currentTarget) {
      setGhost((current) => (current ? null : current));
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const minutes = Math.max(0, Math.min(23 * 60 + 30, Math.floor(((event.clientY - bounds.top) / HOUR_PX) * 60 / 15) * 15));
    setGhost((current) => (current && current.key === key && current.minutes === minutes ? current : { key, minutes }));
  }

  return (
    <div data-spot="" className={`cal-timegrid${days.length === 1 ? " single" : ""}`} style={{ "--cal-days": days.length } as React.CSSProperties}>
      <div className="cal-timegrid-head">
        <span className="cal-timegrid-corner" aria-hidden="true">
          <Clock3 size={13} />
        </span>
        {columns.map(({ day, key }) => {
          const header = (
            <>
              <span>{format(day, "EEE")}</span>
              <strong>{format(day, "d")}</strong>
            </>
          );
          const weekend = day.getDay() === 0 || day.getDay() === 6;
          const className = `cal-timegrid-day${key === todayKey ? " today" : ""}${isSameDay(day, selectedDate) ? " selected" : ""}${weekend ? " weekend" : ""}`;
          return onDayHeader ? (
            <button key={key} type="button" className={className} data-key={`lane-${key}`} onClick={() => onDayHeader(day)} aria-label={`Open ${format(day, "EEEE, MMMM d")} in day view`}>
              {header}
            </button>
          ) : (
            <div key={key} className={className} data-key={`lane-${key}`}>
              {header}
            </div>
          );
        })}
      </div>

      {hasAllDayRow ? (
        <div className="cal-timegrid-allday">
          <span className="cal-timegrid-corner cal-timegrid-allday-label">All day</span>
          {columns.map(({ key, allDay, floatingTasks }) => (
            <div key={key} className="cal-timegrid-allday-cell" data-key={`lane-${key}`}>
              <AnimatePresence>
                {allDay.map((occurrence, index) => (
                  <motion.button
                    key={`ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`}
                    type="button"
                    className={`cal-event cal-event-bar ${eventClass(occurrence.event)}${occurrence.isStart ? "" : " continues-before"}${occurrence.isEnd ? "" : " continues-after"}`}
                    data-key={`ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`}
                    data-spot=""
                    onClick={() => onEventSelect(occurrence.event)}
                    initial={reduceMotion ? false : { opacity: 0, clipPath: "inset(0 100% 0 0 round 6px)" }}
                    animate={{ opacity: 1, clipPath: "inset(0 0% 0 0 round 6px)" }}
                    exit={reduceMotion ? undefined : { opacity: 0, scale: 0.94 }}
                    transition={{ duration: 0.6, ease: EASE, delay: 0.1 + index * 0.05 }}
                  >
                    <strong>{occurrence.event.title}</strong>
                  </motion.button>
                ))}
                {floatingTasks.map((task) => (
                  <motion.button
                    key={`tk-${task.id}`}
                    type="button"
                    className={`calendar-task cal-task-pin color-${listById.get(task.listId)?.color ?? task.color}${taskStateClass(task, todayKey)}`}
                    data-key={`tk-${task.id}`}
                    data-spot=""
                    onClick={() => onTaskSelect(task.id)}
                    title={task.title}
                    initial={reduceMotion ? false : { opacity: 0, scale: 0.94 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={reduceMotion ? undefined : { opacity: 0, scale: 0.94 }}
                    transition={springs.snappy}
                  >
                    <i aria-hidden="true" />
                    <span className="calendar-task-title">{task.title || "Untitled"}{task.parentTitle ? <small className="calendar-parent-context"> · {task.parentTitle}</small> : null}</span>
                    {task.isCompleted ? <Check size={11} aria-hidden="true" /> : null}
                  </motion.button>
                ))}
              </AnimatePresence>
            </div>
          ))}
        </div>
      ) : null}

      <div className="cal-timegrid-scroll" ref={scrollRef}>
        <div className="cal-timegrid-body" style={{ height: 24 * HOUR_PX }}>
          <div className="cal-timegrid-hours" aria-hidden="true">
            {hours.map((hour) => (
              <span key={hour} style={{ top: hour * HOUR_PX }}>
                {hour ? clockLabel(hour * 60) : ""}
              </span>
            ))}
          </div>

          {columns.map(({ day, key, timed, timedTasks }) => (
            <div
              key={key}
              className={`cal-timegrid-lane${key === todayKey ? " today" : ""}${day.getDay() === 0 || day.getDay() === 6 ? " weekend" : ""}`}
              data-key={`lane-${key}`}
              onClick={(event) => handleLaneClick(day, event)}
              onPointerMove={(event) => handleLaneHover(key, event)}
              onPointerLeave={() => setGhost(null)}
              role="presentation"
            >
              {ghost && ghost.key === key ? (
                <span className="cal-ghost" style={{ top: (ghost.minutes / 60) * HOUR_PX, "--hour-px": `${HOUR_PX}px` } as React.CSSProperties} aria-hidden="true">
                  <b>{clockLabel(ghost.minutes)}</b>
                </span>
              ) : null}
              {hours.map((hour) => (
                <i key={hour} className="cal-timegrid-rule" style={{ top: hour * HOUR_PX }} aria-hidden="true" />
              ))}

              <AnimatePresence>
                {timed.map((occurrence, index) => {
                  const top = (occurrence.startMin / 60) * HOUR_PX;
                  const height = Math.max(((occurrence.endMin - occurrence.startMin) / 60) * HOUR_PX, 22);
                  const width = 100 / occurrence.columns;
                  const compact = height < 40;
                  return (
                    <motion.button
                      key={`ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`}
                      type="button"
                      className={`cal-event cal-event-block ${eventClass(occurrence.event)}${compact ? " compact" : ""}${occurrence.isStart ? "" : " continues-before"}${occurrence.isEnd ? "" : " continues-after"}`}
                      style={{ top, height, left: `calc(${occurrence.column * width}% + 2px)`, width: `calc(${width}% - 4px)` }}
                      data-key={`ev-${occurrence.event.occurrenceId ?? occurrence.event.id}`}
                      data-spot=""
                      onClick={() => onEventSelect(occurrence.event)}
                      title={`${occurrenceTime(occurrence)} · ${occurrence.event.title}`}
                      initial={reduceMotion ? false : { opacity: 0, scaleY: 0 }}
                      animate={{ opacity: 1, scaleY: 1 }}
                      exit={reduceMotion ? undefined : { opacity: 0, scaleY: 0.9 }}
                      transition={{ duration: 0.7, ease: EASE, delay: 0.15 + index * 0.06 }}
                    >
                      <span className="cal-event-block-copy">
                        <strong>{occurrence.event.title}</strong>
                        <span className="cal-event-time">{occurrenceTime(occurrence)}</span>
                        {!compact && occurrence.event.location ? (
                          <span className="cal-event-place">
                            <MapPin size={10} /> {occurrence.event.location}
                          </span>
                        ) : null}
                      </span>
                      <EventStatusGlyph event={occurrence.event} />
                    </motion.button>
                  );
                })}
                {timedTasks.map((task) => {
                  const minutes = timeMinutes(task.dueTime) ?? 0;
                  const list = listById.get(task.listId);
                  return (
                    <motion.button
                      key={`tk-${task.id}`}
                      type="button"
                      className={`calendar-task cal-task-pin cal-task-timed color-${listById.get(task.listId)?.color ?? task.color}${taskStateClass(task, todayKey)}`}
                      data-key={`tk-${task.id}`}
                      data-spot=""
                      style={{ top: (minutes / 60) * HOUR_PX - 11 }}
                      onClick={() => onTaskSelect(task.id)}
                      title={`${formattedTime(task.dueTime)} · ${task.title}${list ? ` · ${list.name}` : ""}`}
                      initial={reduceMotion ? false : { opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={reduceMotion ? undefined : { opacity: 0, x: -6 }}
                      transition={springs.snappy}
                    >
                      <i aria-hidden="true" />
                      <span className="calendar-task-title">{task.title || "Untitled"}{task.parentTitle ? <small className="calendar-parent-context"> · {task.parentTitle}</small> : null}</span>
                      {task.isCompleted ? <Check size={11} aria-hidden="true" /> : null}
                    </motion.button>
                  );
                })}
              </AnimatePresence>

              {key === todayKey && nowMinutes !== null ? (
                <span className="cal-now" style={{ top: (nowMinutes / 60) * HOUR_PX }} aria-hidden="true">
                  <i />
                  <b>{clockLabel(nowMinutes)}</b>
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
