"use client";

import { TASK_SORT_LABELS, TASK_VIEW_LABELS, TASK_VIEW_ORDER, taskSortButtonLabel, taskViewButtonLabel } from "./labels";
import { springs } from "@/components/sticky/motion";
import type { StickyTaskSortMode, StickyTaskViewFilter } from "@/types/sticky";
import { motion } from "framer-motion";
import { CalendarDays, CalendarOff, Clock3, History, Layers3, ListChecks, Repeat2, Rows3, Search, Sun, TriangleAlert } from "lucide-react";
import { memo } from "react";

export const TaskViewBar = memo(function TaskViewBar({ taskViewFilter, taskSortMode, counts, reorderLocked, onFilter, onSort }: {
  taskViewFilter: StickyTaskViewFilter;
  taskSortMode: StickyTaskSortMode;
  counts: Record<StickyTaskViewFilter, number>;
  reorderLocked: boolean;
  onFilter: (filter: StickyTaskViewFilter) => void;
  onSort: (mode: StickyTaskSortMode) => void;
}) {
  return (
    <>
    <div className="task-view-row">
    <div className="task-filter-bar" aria-label="Task views">
      {TASK_VIEW_ORDER.map((filter) => {
        const active = taskViewFilter === filter;
        const count = counts[filter];

        return (
          <button
            key={filter}
            type="button"
            className={active ? "active" : ""}
            aria-pressed={active}
            aria-label={taskViewButtonLabel(TASK_VIEW_LABELS[filter], count, active)}
            onClick={() => onFilter(filter)}
          >
            {active ? (
              <motion.span
                className="filter-active-pill"
                layoutId="filter-active-pill"
                transition={springs.snappy}
                aria-hidden="true"
              />
            ) : null}
            {filter === "all" ? <Layers3 size={15} /> : null}
            {filter === "today" ? <Sun size={15} /> : null}
            {filter === "all_today" ? <CalendarDays size={15} /> : null}
            {filter === "daily" ? <Clock3 size={15} /> : null}
            {filter === "due" ? <CalendarDays size={15} /> : null}
            {filter === "undated" ? <CalendarOff size={15} /> : null}
            {filter === "overdue" ? <TriangleAlert size={15} /> : null}
            {filter === "recurring" ? <Repeat2 size={15} /> : null}
            {filter === "subtasks" ? <ListChecks size={15} /> : null}
            <span>{TASK_VIEW_LABELS[filter]}</span>
            <strong>{count}</strong>
          </button>
        );
      })}
    </div>

    <div className="task-sort-row">
      <div className="segmented-control task-sort-control" aria-label="Task sort order">
        <button
          type="button"
          className={taskSortMode === "custom" ? "active" : ""}
          onClick={() => onSort("custom")}
          aria-pressed={taskSortMode === "custom"}
          aria-label={taskSortButtonLabel("custom", taskSortMode === "custom")}
        >
          <Rows3 size={15} />
          <span className="sort-name">{TASK_SORT_LABELS.custom}</span>
        </button>
        <button
          type="button"
          className={taskSortMode === "due" ? "active" : ""}
          onClick={() => onSort("due")}
          aria-pressed={taskSortMode === "due"}
          aria-label={taskSortButtonLabel("due", taskSortMode === "due")}
        >
          <CalendarDays size={15} />
          <span className="sort-name">{TASK_SORT_LABELS.due}</span>
        </button>
        <button
          type="button"
          className={taskSortMode === "added" ? "active" : ""}
          onClick={() => onSort("added")}
          aria-pressed={taskSortMode === "added"}
          aria-label={taskSortButtonLabel("added", taskSortMode === "added")}
        >
          <History size={15} />
          <span className="sort-name">{TASK_SORT_LABELS.added}</span>
        </button>
      </div>
      <span>
        {taskSortMode === "due"
          ? "Earliest first; drag matching times"
          : taskSortMode === "added"
            ? "Newest first, by the moment you added them"
            : "Drag into any order"}
      </span>
    </div>
    </div>

    {reorderLocked ? (
      <div className="filter-banner">
        <Search size={15} />
        Reordering is locked while searching. Clear search to change the saved order.
      </div>
    ) : taskSortMode === "due" ? (
      <div className="filter-banner">
        <CalendarDays size={15} />
        Due dates stay chronological. Drag tasks with the same due date and time to order that group.
      </div>
    ) : taskSortMode === "added" ? (
      <div className="filter-banner">
        <History size={15} />
        Sorted by the moment each task was added, newest first. Switch to Custom to reorder.
      </div>
    ) : null}
    </>
  );
});
