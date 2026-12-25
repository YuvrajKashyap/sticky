"use client";

import type * as React from "react";
import { DateField, NumberField, TimeField } from "./DraftFields";
import { useSortableStyle } from "./dragScale";
import { COLORS, colorLabel } from "./labels";
import type { WorkspacePulse } from "./types";
import { useDraft } from "./useDraft";
import { DatePanel, SchedulerChip, TimePanel, captureDateLabel, captureTimeLabel } from "@/components/sticky/CaptureScheduler";
import { MonthDaysPicker } from "@/components/sticky/MonthDaysPicker";
import { TaskReminderControl } from "@/components/sticky/TaskReminderControl";
import { AnimatedNumber, ArcRing, DrawnCheck, springs } from "@/components/sticky/motion";
import { WEEKDAYS, recurrenceBoundary, recurrenceCadence, recurrenceUsesDays, recurrenceUsesMonthDay, startDayOfWeek, startMonthDay } from "@/lib/sticky/recurrence-labels";
import { itemMatchesView } from "@/lib/sticky/task-filter";
import { byAddedDesc, compareSubtasksByDueSchedule, localDateKey, nowIso, plural, subtaskDueGroupKey } from "@/lib/sticky/workspace-helpers";
import type { RecurrenceFrequency, StickyColor, StickyList, StickyRecurrenceRule, StickySubtask, StickyTask, StickyTaskSortMode, StickyTaskViewFilter } from "@/types/sticky";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { AnimatePresence, motion } from "framer-motion";
import { CalendarDays, Check, ChevronDown, ChevronUp, Clock3, Copy, GripVertical, Layers3, ListChecks, Plus, Repeat2, Sparkles, Trash2, Undo2, X } from "lucide-react";
import { useId, useState } from "react";

/**
 * The details-panel scheduling instrument: two glass chips (date, time) that
 * ignite with a live label once set and open the same HUD calendar / time grid
 * the quick-capture composer uses, wired straight to the task's due fields.
 */
export function DueScheduler({
  dueDate,
  dueTime,
  onPatch,
}: {
  dueDate: string | null;
  dueTime: string | null;
  onPatch: (patch: Partial<StickyTask>) => void;
}) {
  const [openPanel, setOpenPanel] = useState<"date" | "time" | null>(null);
  const hasSchedule = Boolean(dueDate || dueTime);

  return (
    <div className="capture-scheduler due-scheduler">
      <div className="scheduler-chips">
        <SchedulerChip
          icon={<CalendarDays size={15} />}
          label={dueDate ? captureDateLabel(dueDate) : null}
          open={openPanel === "date"}
          ariaLabel={dueDate ? `Due date: ${captureDateLabel(dueDate)}` : "Set a due date"}
          onClick={() => setOpenPanel((current) => (current === "date" ? null : "date"))}
        />
        <SchedulerChip
          icon={<Clock3 size={15} />}
          label={dueTime ? captureTimeLabel(dueTime) : null}
          open={openPanel === "time"}
          ariaLabel={dueTime ? `Due time: ${captureTimeLabel(dueTime)}` : "Set a due time"}
          onClick={() => setOpenPanel((current) => (current === "time" ? null : "time"))}
        />
        <AnimatePresence initial={false}>
          {hasSchedule ? (
            <motion.button
              type="button"
              className="due-clear-chip"
              aria-label="Remove due date and time"
              onClick={() => {
                onPatch({ dueDate: null, dueTime: null });
                setOpenPanel(null);
              }}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.6 }}
              whileTap={{ scale: 0.88 }}
              transition={springs.snappy}
            >
              <X size={13} />
            </motion.button>
          ) : null}
        </AnimatePresence>
      </div>
      <AnimatePresence initial={false}>
        {openPanel ? (
          <motion.div
            key="tray"
            className="scheduler-tray"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={springs.drawer}
          >
            <AnimatePresence initial={false} mode="popLayout">
              <motion.div
                key={openPanel}
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                transition={springs.snappy}
              >
                {openPanel === "date" ? (
                  <DatePanel
                    value={dueDate ?? ""}
                    onPick={(date) => {
                      onPatch({ dueDate: date });
                      setOpenPanel(null);
                    }}
                    onClear={() => onPatch({ dueDate: null, dueTime: null })}
                  />
                ) : (
                  <TimePanel
                    value={dueTime ?? ""}
                    onPick={(time, done) => {
                      onPatch({ dueDate: dueDate ?? localDateKey(), dueTime: time });
                      if (done) {
                        setOpenPanel(null);
                      }
                    }}
                    onClear={() => onPatch({ dueTime: null })}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export type TaskDetailsProps = {
  task: StickyTask | null;
  lists: StickyList[];
  subtasks: StickySubtask[];
  subtaskViewFilter: StickyTaskViewFilter;
  taskSortMode: StickyTaskSortMode;
  reorderLocked: boolean;
  recurrenceRule: StickyRecurrenceRule | null;
  pulse: WorkspacePulse;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  onSavePatch: (patch: Partial<StickyTask>) => void;
  onMove: (listId: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onComplete: () => void;
  onRestore: () => void;
  onAddSubtask: (title: string) => void;
  onUpdateSubtask: (subtaskId: string, patch: Partial<StickySubtask>) => void;
  onMoveSubtask: (subtaskId: string, direction: -1 | 1) => void;
  onDeleteSubtask: (subtaskId: string) => void;
  onToggleRecurrence: (enabled: boolean) => void;
  onUpdateRecurrence: (ruleId: string, patch: Partial<StickyRecurrenceRule>) => void;
};

type EditorProps = Omit<TaskDetailsProps, "task" | "pulse" | "onOpenTask"> & { task: StickyTask };

/** The open task, or the workspace pulse when nothing is selected. */
export function TaskDetailsPanel({ task, pulse, onOpenTask, ...editor }: TaskDetailsProps) {
  return task
    ? <TaskEditor key={task.id} task={task} {...editor} />
    : <PulsePanel pulse={pulse} onClose={editor.onClose} onOpenTask={onOpenTask} />;
}

function PulsePanel({ pulse, onClose, onOpenTask }: Pick<TaskDetailsProps, "pulse" | "onClose" | "onOpenTask">) {
  return (
    <aside className="details-panel empty-details" aria-label="Task details">
      <motion.div
        className="pulse-panel details-scroll"
        key="pulse"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={springs.drawer}
      >
        <div className="pulse-head">
          <div className="pulse-mark">
            <Sparkles size={20} />
          </div>
          <div>
            <p className="eyebrow">Details</p>
            <h3>Select a task</h3>
          </div>
          <button
            className="icon-chip pulse-close"
            type="button"
            onClick={onClose}
            aria-label="Close workspace pulse"
          >
            <X size={18} />
          </button>
        </div>

        <div className="pulse-scoreboard">
          <div>
            <span>Active</span>
            <AnimatedNumber value={pulse.activeCount} className="pulse-number" />
          </div>
          <div>
            <span>Due today</span>
            <AnimatedNumber value={pulse.dueTodayCount} className="pulse-number" />
          </div>
          <div className={pulse.overdueCount ? "needs-attention" : ""}>
            <span>Overdue</span>
            <AnimatedNumber value={pulse.overdueCount} className="pulse-number" />
          </div>
          <div className="pulse-arc-tile">
            <span>Done</span>
            <ArcRing value={pulse.completionRate} size={84} />
          </div>
        </div>

        <div className="pulse-balance">
          <div>
            <ListChecks size={16} />
            <span>{pulse.openSubtasksCount} open {plural(pulse.openSubtasksCount, "subtask")}</span>
          </div>
          <div>
            <Repeat2 size={16} />
            <span>{pulse.recurringCount} repeating {plural(pulse.recurringCount, "task")}</span>
          </div>
        </div>

        <div className="pulse-focus">
          <div className="mini-section-title">
            <CalendarDays size={16} />
            <span>Focus next</span>
            {pulse.busiestListName ? <strong>{pulse.busiestListName}</strong> : null}
          </div>

          {pulse.focusTasks.length ? (
            <div className="pulse-task-list">
              {pulse.focusTasks.map((item) => (
                <button
                  key={item.id}
                  className={`pulse-task color-${item.color}`}
                  type="button"
                  onClick={() => onOpenTask(item.id)}
                >
                  <span className="pulse-task-title">{item.title}</span>
                  <span className="pulse-task-meta">
                    {item.isOverdue ? <strong>Overdue</strong> : null}
                    {item.dueLabel ? <span>{item.dueLabel}</span> : null}
                    <span>{item.listName}</span>
                    {item.openSubtasks ? <span>{item.openSubtasks} {plural(item.openSubtasks, "subtask")}</span> : null}
                    {item.isRecurring ? <span>Repeats</span> : null}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="pulse-empty">
              <Layers3 size={20} />
              <span>All clear</span>
            </div>
          )}
        </div>

        {pulse.busiestListName ? (
          <div className="pulse-footer">
            <span>{pulse.busiestListActiveCount} active in {pulse.busiestListName}</span>
            <strong>{pulse.completedCount} completed</strong>
          </div>
        ) : null}
      </motion.div>
    </aside>
  );
}

function TaskEditor({
  task,
  lists,
  subtasks,
  subtaskViewFilter,
  taskSortMode,
  reorderLocked,
  recurrenceRule,
  onClose,
  onSavePatch,
  onMove,
  onDuplicate,
  onDelete,
  onComplete,
  onRestore,
  onAddSubtask,
  onUpdateSubtask,
  onMoveSubtask,
  onDeleteSubtask,
  onToggleRecurrence,
  onUpdateRecurrence,
}: EditorProps) {
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  // Rendered with the task's id as its key, so drafts always belong to one task.
  const title = useDraft(task.title, (next) => onSavePatch({ title: next }), (next) => next.trim() || null);
  const details = useDraft(task.details, (next) => onSavePatch({ details: next }));
  const subtaskTitleId = useId();
  const recurrenceRestrictionId = useId();
  const subtaskRestrictionId = useId();
  const canHaveSubtasks = !recurrenceRule;
  const canRepeat = subtasks.length === 0;
  const recurrenceBlockedBySubtasks = !recurrenceRule && !canRepeat;
  const subtasksBlockedByRepeat = !canHaveSubtasks;
  const filteredSubtasks = subtaskViewFilter === "all" ? subtasks : subtasks.filter(
    subtask => itemMatchesView(subtask, null, subtaskViewFilter, localDateKey(), true),
  );
  const visibleSubtasks = taskSortMode === "due"
    ? filteredSubtasks.slice().sort(compareSubtasksByDueSchedule)
    : taskSortMode === "added"
      ? filteredSubtasks.slice().sort(byAddedDesc)
      : filteredSubtasks;
  const sortableSubtaskGroups = taskSortMode === "due"
    ? visibleSubtasks.reduce<StickySubtask[][]>((groups, subtask) => {
        const currentGroup = groups.at(-1);

        if (currentGroup?.length && subtaskDueGroupKey(currentGroup[0]) === subtaskDueGroupKey(subtask)) {
          currentGroup.push(subtask);
        } else {
          groups.push([subtask]);
        }

        return groups;
      }, [])
    : [visibleSubtasks];

  function submitSubtask(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canHaveSubtasks || !newSubtaskTitle.trim()) {
      return;
    }

    onAddSubtask(newSubtaskTitle);
    setNewSubtaskTitle("");
  }

  function updateFrequency(frequency: RecurrenceFrequency) {
    if (!recurrenceRule) {
      return;
    }

    const patch: Partial<StickyRecurrenceRule> = { frequency };

    if (recurrenceUsesDays(frequency) && recurrenceRule.daysOfWeek.length === 0) {
      patch.daysOfWeek = [startDayOfWeek(recurrenceRule.startsOn)];
    }

    if (!recurrenceUsesDays(frequency)) {
      patch.daysOfWeek = [];
    }

    if (recurrenceUsesMonthDay(frequency) && recurrenceRule.monthDay === null) {
      patch.monthDay = startMonthDay(recurrenceRule.startsOn);
    }

    if (!recurrenceUsesMonthDay(frequency)) {
      patch.monthDay = null;
    }

    onUpdateRecurrence(recurrenceRule.id, patch);
  }

  function updateEndType(endType: StickyRecurrenceRule["endType"]) {
    if (!recurrenceRule) {
      return;
    }

    onUpdateRecurrence(recurrenceRule.id, {
      endType,
      endDate: endType === "on_date" ? recurrenceRule.endDate ?? recurrenceRule.startsOn : null,
      occurrenceCount:
        endType === "after_count" ? recurrenceRule.occurrenceCount ?? 5 : null,
    });
  }

  function toggleRepeatDay(day: number) {
    if (!recurrenceRule) {
      return;
    }

    const daySet = new Set(recurrenceRule.daysOfWeek);
    if (daySet.has(day) && daySet.size > 1) {
      daySet.delete(day);
    } else {
      daySet.add(day);
    }

    onUpdateRecurrence(recurrenceRule.id, {
      daysOfWeek: [...daySet].sort((a, b) => a - b),
    });
  }

  return (
    <aside className="details-panel" aria-label="Task details">
      <motion.div
        className="details-scroll"
        key={task.id}
        initial={{ opacity: 0, x: 26 }}
        animate={{ opacity: 1, x: 0 }}
        transition={springs.drawer}
      >
        <div className="details-head">
          <div>
            <p className="eyebrow">Task details</p>
            <h3>{task.isCompleted ? "Completed task" : "Task details"}</h3>
          </div>
          <button className="icon-chip" type="button" onClick={onClose} aria-label="Close details">
            <X size={18} />
          </button>
        </div>

        <label className="detail-field title-field">
          <span>Title</span>
          <input
            value={title.value}
            maxLength={180}
            onChange={(event) => title.onChange(event.target.value)}
            onBlur={title.onBlur}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
          />
        </label>

        <label className="detail-field">
          <span>Details</span>
          <textarea
            value={details.value}
            onChange={(event) => details.onChange(event.target.value)}
            onBlur={details.onBlur}
            placeholder="Add context, links, or a note to future you."
          />
        </label>

        <div className="details-grid">
          <label className="detail-field">
            <span>List</span>
            <select value={task.listId} onChange={(event) => onMove(event.target.value)}>
              {lists.map((list) => (
                <option key={list.id} value={list.id}>
                  {list.name}
                </option>
              ))}
            </select>
          </label>

          <label className="detail-field">
            <span>Color</span>
            <select
              value={task.color}
              onChange={(event) => onSavePatch({ color: event.target.value as StickyColor })}
            >
              {COLORS.map((color) => (
                <option key={color} value={color}>
                  {colorLabel(color)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <section className="due-card" aria-label="Due date and time">
          <div className="mini-section-title">
            <CalendarDays size={16} />
            Due
          </div>
          <DueScheduler dueDate={task.dueDate} dueTime={task.dueTime} onPatch={onSavePatch} />
          {/* Visually-hidden exact-entry backing for the glass picker: keeps
              arbitrary/far-future dates typeable and assistive tech well fed. */}
          <div className="due-exact">
            <DateField
              aria-label="Due date"
              tabIndex={-1}
              optional
              value={task.dueDate}
              onCommit={(dueDate) => onSavePatch(dueDate ? { dueDate } : { dueDate: null, dueTime: null })}
            />
            <TimeField
              aria-label="Due time"
              tabIndex={-1}
              value={task.dueTime}
              onCommit={(dueTime) => onSavePatch(dueTime ? { dueDate: task.dueDate ?? localDateKey(), dueTime } : { dueTime: null })}
            />
          </div>
        </section>

        <section className="subtask-card" aria-label="Subtasks">
          <div className="mini-section-title">
            <ListChecks size={16} />
            Subtasks
            {visibleSubtasks.length ? (
              <strong>
                {subtaskViewFilter === "today"
                  ? `${visibleSubtasks.length} due today`
                  : `${visibleSubtasks.filter((subtask) => subtask.isCompleted).length}/${visibleSubtasks.length} done`}
              </strong>
            ) : null}
          </div>

          {visibleSubtasks.length && subtaskViewFilter === "all" ? (
            <div className="subtask-progress" aria-hidden="true">
              <span
                style={{
                  width: `${Math.round(
                    (visibleSubtasks.filter((subtask) => subtask.isCompleted).length / visibleSubtasks.length) * 100,
                  )}%`,
                }}
              />
            </div>
          ) : null}

          {subtaskViewFilter === "all" ? (
            <form className="subtask-form" onSubmit={submitSubtask}>
              <label className="sr-only" htmlFor={subtaskTitleId}>
                New subtask title
              </label>
              <input
                id={subtaskTitleId}
                value={newSubtaskTitle}
                onChange={(event) => setNewSubtaskTitle(event.target.value)}
                placeholder={canHaveSubtasks ? "Add subtask" : "Subtasks are disabled for repeats"}
                disabled={subtasksBlockedByRepeat}
                aria-describedby={subtasksBlockedByRepeat ? subtaskRestrictionId : undefined}
              />
              <button
                type="submit"
                disabled={!newSubtaskTitle.trim() || subtasksBlockedByRepeat}
                aria-label="Add subtask"
                aria-describedby={subtasksBlockedByRepeat ? subtaskRestrictionId : undefined}
              >
                <Plus size={16} />
              </button>
            </form>
          ) : (
            <p className="helper-copy">
              {subtaskViewFilter === "today" || subtaskViewFilter === "all_today" ? "Showing active subtasks due today. Switch to All to add another subtask." : "Showing subtasks matching this view. Switch to All to add another subtask."}
            </p>
          )}

          {subtasksBlockedByRepeat ? (
            <p className="helper-copy" id={subtaskRestrictionId}>
              Repeating tasks do not support subtasks. Remove repeat to add subtasks.
            </p>
          ) : null}

          <div className="subtask-list">
            {sortableSubtaskGroups.map((subtaskGroup) => (
              <SortableContext
                key={taskSortMode === "due" ? subtaskDueGroupKey(subtaskGroup[0]) : "custom-order"}
                items={subtaskGroup.map((subtask) => subtask.id)}
                strategy={verticalListSortingStrategy}
              >
                <AnimatePresence initial={false}>
                  {subtaskGroup.map((subtask, index) => (
                    <SortableSubtaskRow
                      key={subtask.id}
                      subtask={subtask}
                      reorderLocked={reorderLocked}
                      dueGroupKey={taskSortMode === "due" ? subtaskDueGroupKey(subtask) : undefined}
                      canMoveUp={!reorderLocked && index > 0}
                      canMoveDown={!reorderLocked && index < subtaskGroup.length - 1}
                      onUpdate={(patch) => onUpdateSubtask(subtask.id, patch)}
                      onMoveUp={() => onMoveSubtask(subtask.id, -1)}
                      onMoveDown={() => onMoveSubtask(subtask.id, 1)}
                      onDelete={() => onDeleteSubtask(subtask.id)}
                    />
                  ))}
                </AnimatePresence>
              </SortableContext>
            ))}
          </div>

          {visibleSubtasks.length ? (
            <p className="helper-copy subtask-schedule-help">
              {subtaskViewFilter === "today"
                ? taskSortMode === "due"
                  ? "Only today's active subtasks are shown. Matching dates can be reordered."
                  : "Only today's active subtasks are shown. Drag them into any order."
                : "Give each step its own date - the task deadline stays on or after the latest step."}
            </p>
          ) : !subtasksBlockedByRepeat ? (
            <div className="subtask-empty">
              <ListChecks size={18} />
              <span>
                {subtaskViewFilter === "today"
                  ? "No active subtasks are due today."
                  : "No steps yet - break this task down."}
              </span>
            </div>
          ) : null}
        </section>

        <TaskReminderControl task={task} />

        <section className="recurrence-card" aria-label="Recurrence">
          <div className="mini-section-title">
            <Repeat2 size={16} />
            Repeat
          </div>
          <label className="toggle-line">
            <input
              type="checkbox"
              checked={Boolean(recurrenceRule)}
              disabled={recurrenceBlockedBySubtasks}
              aria-describedby={recurrenceBlockedBySubtasks ? recurrenceRestrictionId : undefined}
              onChange={(event) => onToggleRecurrence(event.target.checked)}
            />
            <span>{recurrenceRule ? "Repeating" : "Not repeating"}</span>
          </label>

          {recurrenceBlockedBySubtasks ? (
            <p className="helper-copy" id={recurrenceRestrictionId}>
              Repeating tasks cannot have subtasks. Remove subtasks first.
            </p>
          ) : null}

          {recurrenceRule ? (
            <div className="recurrence-grid">
              <div className={`recurrence-preview${recurrenceRule.paused ? " paused" : ""}`}>
                <strong>{recurrenceRule.paused ? "Repeat paused" : recurrenceCadence(recurrenceRule)}</strong>
                <span>
                  {recurrenceRule.paused
                    ? "New occurrences are held until this repeat is resumed."
                    : recurrenceBoundary(recurrenceRule)}
                </span>
              </div>
              <label className="toggle-line recurrence-state-toggle">
                <input
                  type="checkbox"
                  checked={recurrenceRule.paused}
                  onChange={(event) =>
                    onUpdateRecurrence(recurrenceRule.id, {
                      paused: event.target.checked,
                    })
                  }
                />
                <span>Pause repeat</span>
              </label>
              <label className="detail-field">
                <span>Every</span>
                <NumberField
                  min={1}
                  max={365}
                  value={recurrenceRule.intervalCount}
                  onCommit={(intervalCount) => onUpdateRecurrence(recurrenceRule.id, { intervalCount })}
                />
              </label>
              <label className="detail-field">
                <span>Frequency</span>
                <select
                  value={recurrenceRule.frequency}
                  onChange={(event) => updateFrequency(event.target.value as RecurrenceFrequency)}
                >
                  <option value="daily">Days</option>
                  <option value="weekly">Weeks</option>
                  <option value="monthly">Months</option>
                  <option value="yearly">Years</option>
                  <option value="custom">Custom</option>
                </select>
              </label>
              <label className="detail-field">
                <span>Starts</span>
                <DateField
                  value={recurrenceRule.startsOn}
                  onCommit={(startsOn) => startsOn && onUpdateRecurrence(recurrenceRule.id, { startsOn })}
                />
              </label>
              {recurrenceUsesDays(recurrenceRule.frequency) ? (
                <div className="repeat-days" aria-label="Repeat days">
                  {WEEKDAYS.map((day) => {
                    const active = recurrenceRule.daysOfWeek.includes(day.value);
                    return (
                      <button
                        key={day.value}
                        type="button"
                        className={active ? "active" : ""}
                        aria-pressed={active}
                        aria-label={day.name}
                        onClick={() => toggleRepeatDay(day.value)}
                      >
                        {day.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {recurrenceRule.frequency === "monthly" ? (
                <MonthDaysPicker value={recurrenceRule.monthDays?.length ? recurrenceRule.monthDays : [recurrenceRule.monthDay ?? startMonthDay(recurrenceRule.startsOn)]}
                  onChange={(monthDays) => onUpdateRecurrence(recurrenceRule.id, { monthDays })} />
              ) : recurrenceUsesMonthDay(recurrenceRule.frequency) ? (
                <label className="detail-field">
                  <span>Month day</span>
                  <NumberField
                    min={1}
                    max={31}
                    value={recurrenceRule.monthDay ?? startMonthDay(recurrenceRule.startsOn)}
                    onCommit={(monthDay) => onUpdateRecurrence(recurrenceRule.id, { monthDay })}
                  />
                </label>
              ) : null}
              <label className="detail-field">
                <span>Ends</span>
                <select
                  value={recurrenceRule.endType}
                  onChange={(event) => updateEndType(event.target.value as StickyRecurrenceRule["endType"])}
                >
                  <option value="never">Never</option>
                  <option value="on_date">On date</option>
                  <option value="after_count">After count</option>
                </select>
              </label>
              {recurrenceRule.endType === "on_date" ? (
                <label className="detail-field">
                  <span>End date</span>
                  <DateField
                    min={recurrenceRule.startsOn}
                    value={recurrenceRule.endDate}
                    onCommit={(endDate) => endDate && onUpdateRecurrence(recurrenceRule.id, {
                      endDate: endDate < recurrenceRule.startsOn ? recurrenceRule.startsOn : endDate,
                    })}
                  />
                </label>
              ) : null}
              {recurrenceRule.endType === "after_count" ? (
                <label className="detail-field">
                  <span>Count</span>
                  <NumberField
                    min={1}
                    max={9999}
                    value={recurrenceRule.occurrenceCount ?? 5}
                    onCommit={(occurrenceCount) => onUpdateRecurrence(recurrenceRule.id, { occurrenceCount })}
                  />
                </label>
              ) : null}
            </div>
          ) : null}
        </section>

        <div className="details-actions">
          <button
            className="secondary-action compact"
            type="button"
            onClick={onDuplicate}
            aria-label={`Duplicate ${task.title}`}
          >
            <Copy size={16} />
            Duplicate
          </button>
          {task.isCompleted ? (
            <button
              className="secondary-action compact"
              type="button"
              onClick={onRestore}
              aria-label={`Restore ${task.title}`}
            >
              <Undo2 size={16} />
              Restore
            </button>
          ) : (
            <button
              className="primary-action compact"
              type="button"
              onClick={onComplete}
              aria-label={`Complete ${task.title}`}
            >
              <Check size={16} />
              Complete
            </button>
          )}
          <button
            className="danger-action"
            type="button"
            onClick={onDelete}
            aria-label={`Delete ${task.title}`}
          >
            <Trash2 size={16} />
            Delete
          </button>
        </div>
      </motion.div>
    </aside>
  );
}

export function SortableSubtaskRow({
  subtask,
  reorderLocked,
  dueGroupKey,
  canMoveUp,
  canMoveDown,
  onUpdate,
  onMoveUp,
  onMoveDown,
  onDelete,
}: {
  subtask: StickySubtask;
  reorderLocked: boolean;
  dueGroupKey?: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onUpdate: (patch: Partial<StickySubtask>) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
}) {
  const title = useDraft(subtask.title, (next) => onUpdate({ title: next }), (next) => next.trim() || null);
  const { attributes, isDragging, listeners, setActivatorNodeRef, setNodeRef, active: dragged, transform, transition } = useSortable({
    id: subtask.id,
    data: { type: "subtask", listId: subtask.taskId, dueGroupKey, label: subtask.title },
    disabled: reorderLocked,
  });
  const style = useSortableStyle({ transform, transition });
  const isOverdue = Boolean(
    subtask.dueDate && !subtask.isCompleted && subtask.dueDate < localDateKey(),
  );

  return (
    <div ref={setNodeRef} style={style} className={`subtask-shell${isDragging ? " lifted" : ""}`}>
    <motion.div
      className={`subtask-row${subtask.isCompleted ? " done" : ""}${isDragging ? " dragging" : ""}`}
      layout={dragged ? false : "position"}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -14 }}
      transition={springs.snappy}
    >
      <button
        className={`subtask-check${subtask.isCompleted ? " done" : ""}`}
        type="button"
        onClick={() =>
          onUpdate({
            isCompleted: !subtask.isCompleted,
            completedAt: subtask.isCompleted ? null : nowIso(),
          })
        }
        aria-label={`${subtask.isCompleted ? "Restore" : "Complete"} subtask: ${subtask.title}`}
      >
        <DrawnCheck checked={subtask.isCompleted} size={13} />
      </button>
      <div className="subtask-main">
        <input
          value={title.value}
          maxLength={160}
          onChange={(event) => title.onChange(event.target.value)}
          onBlur={title.onBlur}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
          aria-label={`Subtask title: ${subtask.title}`}
          className={`subtask-title${subtask.isCompleted ? " done" : ""}`}
        />
        <div className="subtask-meta">
          <span
            className={`subtask-date-chip${subtask.dueDate ? " set" : ""}${isOverdue ? " overdue" : ""}`}
          >
            <CalendarDays size={12} />
            <span className="subtask-date-label">
              {subtask.dueDate
                ? captureDateLabel(subtask.dueDate)
                : "Add date"}
            </span>
            <DateField
              optional
              value={subtask.dueDate}
              onCommit={(dueDate) => onUpdate({ dueDate })}
              aria-label={`Due date for subtask: ${subtask.title}`}
              className="subtask-date"
            />
          </span>
          {isOverdue ? <span className="subtask-overdue-tag">Overdue</span> : null}
          <div className="subtask-tools">
            <button
              className="subtask-move"
              type="button"
              onClick={onMoveUp}
              disabled={!canMoveUp}
              aria-label={`Move ${subtask.title} up`}
            >
              <ChevronUp size={14} />
            </button>
            <button
              className="subtask-move"
              type="button"
              onClick={onMoveDown}
              disabled={!canMoveDown}
              aria-label={`Move ${subtask.title} down`}
            >
              <ChevronDown size={14} />
            </button>
            <button
              ref={setActivatorNodeRef}
              className="subtask-drag"
              type="button"
              disabled={reorderLocked}
              {...attributes}
              {...listeners}
              aria-label={`Reorder subtask: ${subtask.title}`}
            >
              <GripVertical size={15} />
            </button>
            <button
              className="subtask-delete"
              type="button"
              onClick={onDelete}
              aria-label={`Delete subtask: ${subtask.title}`}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </div>
    </motion.div>
    </div>
  );
}
