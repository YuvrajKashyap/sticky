"use client";

import type * as React from "react";
import type { CaptureStore } from "./captureStore";
import { useSortableStyle } from "./dragScale";
import { HighlightText } from "./HighlightText";
import { CompletedPile, PausedPile } from "./ListPiles";
import { PlateTaskGroups } from "./PlateTaskGroups";
import { QuickCapture } from "./QuickCapture";
import { SortableTaskCard, type TaskCardHandlers } from "./TaskCard";
import { TASK_VIEW_LABELS } from "./labels";
import type { BoardColumn } from "./types";
import { NO_SUBTASKS } from "./useBoardModel";
import { springs } from "@/components/sticky/motion";
import { pointerPercent } from "@/lib/sticky/pointer-position";
import { getPlateTaskGroups, listSlug, plural, taskDueGroupKeyForView, tasksShareDueGroupForView } from "@/lib/sticky/workspace-helpers";
import type { StickyList, StickyRecurrenceRule, StickySubtask, StickyTask, StickyTaskSortMode, StickyTaskViewFilter } from "@/types/sticky";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { AnimatePresence, motion } from "framer-motion";
import { Layers3, Plus } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";

export type BoardColumnHandlers = TaskCardHandlers & {
  activateList: (listId: string) => void;
  startTaskInList: (listId: string) => void;
  prepareQuickAdd: () => void;
  submitCapture: (openCreated: boolean) => void;
  renameList: (listId: string) => void;
  requestDeleteList: (listId: string) => void;
  toggleCompletedPile: (listId: string) => void;
  restoreTask: (taskId: string) => void;
  requestClearCompleted: (listId: string) => void;
  resumeRoutine: (ruleId: string) => void;
};

export const StickyBoardColumn = memo(function StickyBoardColumn({
  column, columnIndex, active, renderImmediately, lists, capture, quickInputRef, searchQuery, taskViewFilter, taskSortMode,
  reorderLocked, dragActive, dropTarget, selectedTaskId, subtasksByTask, recurrenceByTask, todayKey, handlers,
}: {
  column: BoardColumn;
  columnIndex: number;
  active: boolean;
  renderImmediately: boolean;
  lists: StickyList[];
  capture: CaptureStore;
  quickInputRef: React.RefObject<HTMLInputElement | null>;
  searchQuery: string;
  taskViewFilter: StickyTaskViewFilter;
  taskSortMode: StickyTaskSortMode;
  reorderLocked: boolean;
  dragActive: boolean;
  /** A task from another list is hovering here and would land in this one. */
  dropTarget: boolean;
  selectedTaskId: string | null;
  subtasksByTask: Map<string, StickySubtask[]>;
  recurrenceByTask: Map<string, StickyRecurrenceRule>;
  todayKey: string;
  handlers: BoardColumnHandlers;
}) {
  const columnRef = useRef<HTMLElement | null>(null);
  const [nearViewport, setNearViewport] = useState(renderImmediately);
  const { list, activeTasks, visibleTasks, completedTasks, completedOpen } = column;
  const contentReady = renderImmediately || nearViewport;
  const taskViewFiltered = taskViewFilter !== "all";
  const plateGroups = useMemo(
    () => (list.name.toLowerCase() === "plate" && !taskViewFiltered ? getPlateTaskGroups(visibleTasks) : []),
    [list.name, taskViewFiltered, visibleTasks],
  );
  const groupKey = (task: StickyTask) => taskDueGroupKeyForView(task, subtasksByTask.get(task.id) ?? NO_SUBTASKS, taskViewFilter, todayKey);
  const sortableTaskGroups = taskSortMode === "due"
    ? visibleTasks.reduce<StickyTask[][]>((groups, task) => {
        const current = groups.at(-1);
        if (current && tasksShareDueGroupForView(current[0], task, subtasksByTask, taskViewFilter, todayKey)) current.push(task);
        else groups.push([task]);
        return groups;
      }, [])
    : [visibleTasks];
  const paperDepth = (columnIndex % 3) + 1;
  const emptyTitle = taskViewFiltered ? `No ${TASK_VIEW_LABELS[taskViewFilter].toLowerCase()} tasks` : "No tasks yet";
  const emptyBody = taskViewFiltered ? "Switch views to see the rest of this list." : "Add a task to start this list.";
  const { attributes, isDragging, listeners, setActivatorNodeRef, setNodeRef, transform, transition } = useSortable({ id: `board:${list.id}`, data: { type: "board-list", label: `list ${list.name}` } });
  const sortableStyle = useSortableStyle({ transform, transition });

  useEffect(() => {
    const node = columnRef.current;
    if (renderImmediately || !node || typeof IntersectionObserver === "undefined") {
       
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      // Resize and scroll can queue multiple observations before delivery.
      // The last entry is the current visibility, not the first queued state.
      (entries) => setNearViewport(entries.at(-1)?.isIntersecting ?? false),
      { root: node.closest<HTMLElement>(".board-scroll"), rootMargin: "0px 420px", threshold: 0.01 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [renderImmediately]);

  return (
    <section
      ref={(node) => {
        columnRef.current = node;
        setNodeRef(node);
      }}
      className={`board-column color-${list.color} paper-depth-${paperDepth}${active ? " active" : ""}${isDragging ? " dragging-column" : ""}${dropTarget ? " drop-target" : ""}`}
      aria-label={`List ${list.name}`}
      data-list-id={list.id}
      data-list-slug={listSlug(list.name)}
      data-paper-depth={paperDepth}
      style={{ ...sortableStyle, ["--col-delay" as string]: `${Math.min(columnIndex * 55, 500)}ms` }}
      onPointerMove={(event) => {
        const node = columnRef.current;
        if (!node) return;
        const rect = node.getBoundingClientRect();
        node.style.setProperty("--mx", pointerPercent(event.clientX, rect.left, rect.width));
        node.style.setProperty("--my", pointerPercent(event.clientY, rect.top, rect.height));
      }}
    >
      <span className="column-paper-stack" aria-hidden="true" />
      <motion.span
        className="column-pin"
        aria-hidden="true"
        initial={{ y: -16, opacity: 0, scale: 1.25 }}
        animate={{ y: 0, opacity: 1, scale: 1 }}
        transition={{ ...springs.bouncy, delay: Math.min(columnIndex * 0.055, 0.5) + 0.16 }}
      />

      <header
        // Only the header itself starts a keyboard drag, so Enter on a button inside it presses that button.
        ref={setActivatorNodeRef}
        className="column-header"
        {...attributes}
        {...listeners}
        aria-label={`Reorder list ${list.name}`}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest(".column-header-actions")) handlers.activateList(list.id);
        }}
      >
        <button className="column-title-button" type="button">
          <h2><HighlightText text={list.name} query={searchQuery} /></h2>
          <span>{activeTasks.length} active / {column.completedCount} done</span>
        </button>
        <div className="column-header-actions">
          <button
            className="column-menu"
            type="button"
            onClick={() => handlers.renameList(list.id)}
            aria-label={active ? `Rename current list ${list.name}` : `Rename list ${list.name}`}
          >
            <span className="column-menu-dots" aria-hidden="true"><span /><span /><span /></span>
          </button>
          <button className="sr-only" type="button" onClick={() => handlers.requestDeleteList(list.id)} aria-label={`Delete ${list.name}`}>
            Delete list
          </button>
        </div>
      </header>

      {active ? (
        <QuickCapture
          list={list}
          lists={lists}
          store={capture}
          inputRef={quickInputRef}
          onPrepare={handlers.prepareQuickAdd}
          onSubmit={handlers.submitCapture}
        />
      ) : (
        <button className="board-add-task" type="button" onClick={() => handlers.startTaskInList(list.id)}>
          <span><Plus size={17} /></span>
          Add a task
        </button>
      )}

      <div className="task-lane">
        {!contentReady && visibleTasks.length ? (
          <button
            className="deferred-task-loader"
            type="button"
            onClick={() => setNearViewport(true)}
            aria-label={`Load ${visibleTasks.length} ${plural(visibleTasks.length, "task")} in ${list.name}`}
          >
            <Layers3 size={15} aria-hidden="true" />
            <span>{visibleTasks.length} {plural(visibleTasks.length, "task")}</span>
          </button>
        ) : plateGroups.length ? (
          <PlateTaskGroups
            groups={plateGroups}
            searchQuery={searchQuery}
            selectedTaskId={selectedTaskId}
            onOpenTask={handlers.openTask}
            onCompleteTask={handlers.completeTask}
          />
        ) : visibleTasks.length ? (
          sortableTaskGroups.map((group) => (
            <SortableContext
              key={taskSortMode === "due" ? groupKey(group[0]) : "custom-order"}
              items={group.map((task) => task.id)}
              strategy={verticalListSortingStrategy}
            >
              <AnimatePresence initial={false}>
                {group.map((task, index) => (
                  <SortableTaskCard
                    key={task.id}
                    task={task}
                    active={task.id === selectedTaskId}
                    dragActive={dragActive}
                    subtasks={subtasksByTask.get(task.id) ?? NO_SUBTASKS}
                    recurrenceRule={recurrenceByTask.get(task.id) ?? null}
                    taskViewFilter={taskViewFilter}
                    todayKey={todayKey}
                    searchQuery={searchQuery}
                    reorderDisabled={reorderLocked}
                    dueGroupKey={taskSortMode === "due" ? groupKey(task) : undefined}
                    canMoveUp={!reorderLocked && taskSortMode !== "added" && index > 0}
                    canMoveDown={!reorderLocked && taskSortMode !== "added" && index < group.length - 1}
                    handlers={handlers}
                  />
                ))}
              </AnimatePresence>
            </SortableContext>
          ))
        ) : active ? (
          <EmptyState title={emptyTitle} body={emptyBody} />
        ) : null}
      </div>

      <PausedPile listName={list.name} routines={column.pausedRoutines} searchQuery={searchQuery} onResume={handlers.resumeRoutine} />
      <CompletedPile
        active={active}
        listName={list.name}
        listId={active ? "completed-stickies-list" : `completed-tasks-${list.id}`}
        tasks={completedTasks}
        count={column.completedCount}
        open={completedOpen}
        ready={contentReady}
        searchQuery={searchQuery}
        onToggle={() => {
          setNearViewport(true);
          handlers.toggleCompletedPile(list.id);
        }}
        onRestore={handlers.restoreTask}
        onOpen={handlers.openTask}
        onDelete={handlers.requestDeleteTask}
        onClear={() => handlers.requestClearCompleted(list.id)}
      />
    </section>
  );
});

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="empty-state">
      <div className="empty-stack" aria-hidden="true"><span /><span /><span /></div>
      <h3>{title}</h3>
      <p>{body}</p>
    </div>
  );
}
