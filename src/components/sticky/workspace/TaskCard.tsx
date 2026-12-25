"use client";

import type * as React from "react";
import { HighlightText } from "./HighlightText";
import { useSortableStyle } from "./dragScale";
import type { WorkspaceActions } from "./task-actions";
import { ConfettiBurst, DrawnCheck, springs } from "@/components/sticky/motion";
import { recurrenceCadence } from "@/lib/sticky/recurrence-labels";
import { matchingTaskItems } from "@/lib/sticky/task-filter";
import { humanDue, nowIso, plural, visualVariant } from "@/lib/sticky/workspace-helpers";
import { captureDateLabel } from "@/components/sticky/CaptureScheduler";
import type { StickyRecurrenceRule, StickySubtask, StickyTask, StickyTaskViewFilter } from "@/types/sticky";
import { useSortable } from "@dnd-kit/sortable";
import { DragOverlay } from "@dnd-kit/core";
import { isActiveOccurrence } from "@sticky/domain";
import { PresenceContext, motion } from "framer-motion";
import { CalendarDays, Check, ChevronDown, ChevronUp, GripVertical, ListChecks, Repeat2, Trash2 } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

export type TaskCardHandlers = {
  openTask: (taskId: string) => void;
  completeTask: (taskId: string) => void;
  requestDeleteTask: (taskId: string) => void;
  moveTaskInOrder: (taskId: string, direction: -1 | 1) => void;
  updateSubtask: WorkspaceActions["updateSubtask"];
};

type CardContent = {
  task: StickyTask;
  subtasks: StickySubtask[];
  recurrenceRule: StickyRecurrenceRule | null;
  searchQuery: string;
  taskViewFilter: StickyTaskViewFilter;
  todayKey: string;
};

function useCardItems({ task, subtasks, recurrenceRule, taskViewFilter, todayKey, searchQuery }: CardContent) {
  return useMemo(() => {
    const ids = new Set(matchingTaskItems(task, subtasks, recurrenceRule?.frequency ?? null, taskViewFilter, todayKey, searchQuery).map((item) => item.id));
    return { contextOnly: !ids.has(task.id), visibleChildren: subtasks.filter((child) => ids.has(child.id)) };
  }, [recurrenceRule, searchQuery, subtasks, task, taskViewFilter, todayKey]);
}

/** Title, details, chips and subtasks: the same on the board and while lifted. */
function CardText({ task, subtasks, recurrenceRule, searchQuery, todayKey, contextOnly, visibleChildren, onOpen, onCompleteSubtask }: Omit<CardContent, "taskViewFilter"> & {
  contextOnly: boolean;
  visibleChildren: StickySubtask[];
  onOpen?: () => void;
  onCompleteSubtask?: (id: string) => void;
}) {
  const dueLabel = humanDue(task);
  const openSubtasks = subtasks.filter((subtask) => !subtask.isCompleted).length;
  const recurrenceLabel = recurrenceRule ? (recurrenceRule.paused ? "Repeat paused" : recurrenceCadence(recurrenceRule)) : null;
  return (
    <>
      <button className="task-body-button" type="button" onClick={onOpen}>
        <span className="task-title"><HighlightText text={task.title} query={searchQuery} /></span>
        {!contextOnly && task.details ? (
          <span className="task-details"><HighlightText text={task.details} query={searchQuery} /></span>
        ) : null}
        {!contextOnly && (dueLabel || openSubtasks || recurrenceLabel) ? (
          <span className="task-meta-row">
            {dueLabel ? (
              <span className={task.dueDate && task.dueDate < todayKey ? "meta-chip overdue" : "meta-chip"}>
                <CalendarDays size={13} /> <HighlightText text={dueLabel} query={searchQuery} />
              </span>
            ) : null}
            {openSubtasks ? <span className="meta-chip"><ListChecks size={13} /> {openSubtasks} {plural(openSubtasks, "subtask")}</span> : null}
            {recurrenceLabel ? (
              <span className="meta-chip"><Repeat2 size={13} /> <HighlightText text={recurrenceLabel} query={searchQuery} /></span>
            ) : null}
          </span>
        ) : null}
      </button>
      {visibleChildren.length ? (
        <div className="board-subtasks" aria-label={`Subtasks of ${task.title}`}>
          {visibleChildren.map((child) => (
            <div className="board-subtask" key={child.id} data-subtask-id={child.id}>
              <button className="task-check" type="button" aria-label={`Complete subtask: ${child.title}`} onClick={() => onCompleteSubtask?.(child.id)}>
                <Check size={14} className="task-check-hint" aria-hidden="true" />
              </button>
              <button className="task-body-button" type="button" aria-label={`Edit subtask: ${child.title}`} onClick={onOpen}>
                <span className="task-title"><HighlightText text={child.title} query={searchQuery} /></span>
                {child.dueDate ? (
                  <span className={`meta-chip${child.dueDate < todayKey ? " overdue" : ""}`}><CalendarDays size={12} />{captureDateLabel(child.dueDate)}</span>
                ) : null}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

export const SortableTaskCard = memo(function SortableTaskCard({
  active, dragActive, reorderDisabled, dueGroupKey, canMoveUp, canMoveDown, handlers, ...content
}: CardContent & {
  active: boolean;
  /** Any task is being dragged: cards hold still for the drag to place them. */
  dragActive: boolean;
  reorderDisabled: boolean;
  dueGroupKey?: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  handlers: TaskCardHandlers;
}) {
  const { task, searchQuery } = content;
  const { contextOnly, visibleChildren } = useCardItems(content);
  const { attributes, isDragging, listeners, setActivatorNodeRef, setNodeRef, transform, transition } = useSortable({
    id: task.id,
    data: { type: "task", listId: task.listId, dueGroupKey, label: task.title },
    disabled: reorderDisabled || !isActiveOccurrence(task),
  });
  const style = useSortableStyle({ transform, transition });
  // Saving never waits for this: the check is drawn on a card that is already
  // done, while it leaves the list.
  const [completing, setCompleting] = useState(false);
  const lifted = isDragging;

  useEffect(() => {
    if (!completing) return;
    const timer = window.setTimeout(() => setCompleting(false), 900);
    return () => window.clearTimeout(timer);
  }, [completing]);

  const open = () => handlers.openTask(task.id);

  return (
    <div ref={setNodeRef} style={style} className={`task-card-shell${lifted ? " lifted" : ""}`}>
      <motion.article
        layout={dragActive ? false : "position"}
        initial={lifted || dragActive ? false : { opacity: 0, y: 14, scale: 0.97 }}
        animate={completing ? { opacity: 1, y: 0, scale: 0.98, rotate: -1.1 } : { opacity: 1, y: 0, scale: 1, rotate: 0 }}
        exit={lifted || dragActive
          ? undefined
          : completing
            ? { opacity: 0, y: 44, scale: 0.86, rotate: 2.2, transition: { delay: 0.42, duration: 0.3, ease: [0.5, 0, 0.75, 0.4] } }
            : { opacity: 0, x: -22, scale: 0.96 }}
        transition={springs.paper}
        data-task-id={task.id}
        data-context-only={contextOnly || undefined}
        data-paper-variant={visualVariant(task.id, 3)}
        data-tape-variant={visualVariant(`${task.id}:tape`, 3)}
        className={`task-card color-${task.color}${active ? " selected" : ""}${lifted ? " dragging" : ""}${completing ? " completing" : ""}`}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) open();
        }}
      >
        <span className="task-card-tape" aria-hidden="true" />
        <button
          className="task-check"
          type="button"
          onClick={() => {
            if (completing) return;
            setCompleting(true);
            handlers.completeTask(task.id);
          }}
          disabled={contextOnly}
          aria-label={`Complete ${task.title}`}
        >
          <Check size={15} className="task-check-hint" aria-hidden="true" />
          <DrawnCheck checked={completing} size={16} />
          {/* Particles that appear while the card is leaving must not hold it back. */}
          {completing ? <PresenceContext.Provider value={null}><ConfettiBurst /></PresenceContext.Provider> : null}
        </button>
        <CardText
          {...content}
          searchQuery={searchQuery}
          contextOnly={contextOnly}
          visibleChildren={visibleChildren}
          onOpen={open}
          onCompleteSubtask={(id) => handlers.updateSubtask(id, { isCompleted: true, completedAt: nowIso() })}
        />
        <div className="task-actions">
          <button className="task-move" type="button" onClick={() => handlers.moveTaskInOrder(task.id, -1)} disabled={!canMoveUp} aria-label={`Move ${task.title} up`}>
            <ChevronUp size={15} />
          </button>
          <button className="task-move" type="button" onClick={() => handlers.moveTaskInOrder(task.id, 1)} disabled={!canMoveDown} aria-label={`Move ${task.title} down`}>
            <ChevronDown size={15} />
          </button>
          <button
            ref={setActivatorNodeRef}
            className="task-drag"
            type="button"
            disabled={reorderDisabled}
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${task.title}`}
          >
            <GripVertical size={16} />
          </button>
          <button className="task-more" type="button" onClick={() => handlers.requestDeleteTask(task.id)} aria-label={`Delete ${task.title}`}>
            <Trash2 size={15} />
          </button>
        </div>
      </motion.article>
    </div>
  );
});

const DROP_ANIMATION = { duration: 210, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" };

/** The lifted card that follows the pointer, above everything else. */
export function TaskDragLayer({ content, scale }: { content: CardContent | null; scale: number }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- document.body exists only after mount
  useEffect(() => setHost(document.body), []);
  if (!host) return null;
  return createPortal(
    <DragOverlay dropAnimation={DROP_ANIMATION} zIndex={90}>
      {content ? <TaskDragPreview content={content} scale={scale} /> : null}
    </DragOverlay>,
    host,
  );
}

function TaskDragPreview({ content, scale }: { content: CardContent; scale: number }) {
  const items = useCardItems(content);
  return (
    <div className="task-drag-layer" style={{ zoom: scale } as React.CSSProperties} aria-hidden="true">
      <article className={`task-card drag-preview color-${content.task.color}`}>
        <span className="task-check" />
        <CardText {...content} {...items} />
        <span className="task-drag"><GripVertical size={16} /></span>
      </article>
    </div>
  );
}
