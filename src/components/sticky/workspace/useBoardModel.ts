"use client";

/* eslint-disable react-hooks/refs */

import { useMemo, useRef } from "react";
import { isActiveOccurrence } from "@sticky/domain";
import { calendarTaskItems, matchingTaskItems } from "@/lib/sticky/task-filter";
import { compareDueSchedules } from "@/lib/sticky/task-order";
import { byAddedDesc, bySortOrder, compareTasksForView, countTextMatches, humanDue, recurrenceFamilyKey, taskFindText } from "@/lib/sticky/workspace-helpers";
import type { StickySubtask, StickyTask, StickyTaskSortMode, StickyTaskViewFilter, StickyWorkspaceData } from "@/types/sticky";
import { TASK_VIEW_ORDER } from "./labels";
import type { BoardColumn, SearchResultItem, WorkspacePulse } from "./types";

export const NO_SUBTASKS: StickySubtask[] = [];

const sameItems = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((item, index) => item === b[index]);

/** Hands back the previous map when nothing in it changed. */
function useSteadyMap<K, V>(next: Map<K, V>) {
  const previous = useRef(next);
  const steady = previous.current.size === next.size && [...next].every(([key, value]) => previous.current.get(key) === value);
  if (!steady) previous.current = next;
  return previous.current;
}

function reuseColumn(previous: BoardColumn | undefined, next: BoardColumn): BoardColumn {
  if (!previous) return next;
  const result = { ...next };
  for (const key of ["activeTasks", "visibleTasks", "completedTasks", "pausedRoutines"] as const) {
    if (sameItems(previous[key], next[key])) (result as Record<string, unknown>)[key] = previous[key];
  }
  return (Object.keys(next) as Array<keyof BoardColumn>).every((key) => previous[key] === result[key]) ? previous : result;
}

/** Everything the board, header, search and overview read, derived in one place. */
export function useBoardModel({ workspace, todayKey, taskViewFilter, taskSortMode, searchText }: {
  workspace: StickyWorkspaceData;
  todayKey: string;
  taskViewFilter: StickyTaskViewFilter;
  taskSortMode: StickyTaskSortMode;
  searchText: string;
}) {
  const { lists, tasks, subtasks, recurrenceRules, pausedRoutines, history } = workspace;
  const { completedOpenByList } = workspace.preferences;
  const selectedListId = workspace.userState.selectedListId;
  const searchQuery = searchText.trim().toLowerCase();

  const { sortedLists, unarchivedLists, archivedLists, visibleBoardLists, unarchivedListIds, listById } = useMemo(() => {
    const sorted = lists.slice().sort(bySortOrder);
    const unarchived = sorted.filter((list) => !list.archivedAt);
    return {
      sortedLists: sorted,
      unarchivedLists: unarchived,
      archivedLists: sorted.filter((list) => list.archivedAt)
        .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "") || bySortOrder(a, b)),
      visibleBoardLists: unarchived.filter((list) => list.isVisibleOnBoard),
      unarchivedListIds: new Set(unarchived.map((list) => list.id)),
      listById: new Map(lists.map((list) => [list.id, list])),
    };
  }, [lists]);

  const activeListId = selectedListId === null
    ? null
    : unarchivedLists.some((list) => list.id === selectedListId)
      ? selectedListId
      : visibleBoardLists[0]?.id ?? unarchivedLists[0]?.id ?? null;
  const activeList = unarchivedLists.find((list) => list.id === activeListId) ?? null;

  const subtasksByTask = useMemo(() => {
    const map = new Map<string, StickySubtask[]>();
    for (const subtask of subtasks) map.set(subtask.taskId, [...(map.get(subtask.taskId) ?? []), subtask]);
    map.forEach((items) => items.sort(bySortOrder));
    return map;
  }, [subtasks]);

  const recurrenceByTask = useSteadyMap(useMemo(() => {
    const map = new Map(recurrenceRules.map((rule) => [rule.taskId, rule]));
    const rules = new Map(recurrenceRules.map((rule) => [rule.id, rule]));
    for (const task of tasks) {
      const rule = task.routineId ? rules.get(task.routineId) : null;
      if (rule) map.set(task.id, rule);
    }
    return map;
  }, [recurrenceRules, tasks]));

  const recurringTaskIds = useMemo(() => {
    const families = new Set(tasks.filter((task) => recurrenceByTask.has(task.id)).map(recurrenceFamilyKey));
    return new Set(tasks
      .filter((task) => recurrenceByTask.has(task.id) || (task.isCompleted && families.has(recurrenceFamilyKey(task))))
      .map((task) => task.id));
  }, [recurrenceByTask, tasks]);

  const listStats = useMemo(() => {
    const stats = new Map(lists.map((list) => [list.id, { active: 0, completed: 0 }]));
    for (const task of tasks) {
      const item = stats.get(task.listId);
      if (!item) continue;
      if (task.isCompleted) item.completed += 1;
      // `todayKey` is a dependency because a routine day stops being active at midnight.
      else if (todayKey && isActiveOccurrence(task)) item.active += 1;
    }
    if (history) {
      for (const [id, counts] of stats) {
        counts.completed = Math.max(0, counts.completed + (history.completedCounts[id] ?? 0) - (history.loadedCounts[id] ?? 0));
      }
    }
    return stats;
  }, [history, lists, tasks, todayKey]);

  /** The title and the filters describe the same tasks: this list, or the board. */
  const scope = useMemo(() => {
    const ids = new Set(activeListId ? [activeListId] : visibleBoardLists.map((list) => list.id));
    const scoped = tasks.filter((task) => ids.has(task.listId)).sort(bySortOrder);
    const scopedIds = new Set(scoped.map((task) => task.id));
    let active = 0;
    let completed = 0;
    for (const id of ids) {
      active += listStats.get(id)?.active ?? 0;
      completed += listStats.get(id)?.completed ?? 0;
    }
    const openSubtasks = subtasks.filter((subtask) => !subtask.isCompleted && scopedIds.has(subtask.taskId)).length;
    const counts = Object.fromEntries(TASK_VIEW_ORDER.map((filter) => [filter, filter === "all"
      ? active
      : scoped.reduce((count, task) => count + matchingTaskItems(
          task, subtasksByTask.get(task.id) ?? NO_SUBTASKS, recurrenceByTask.get(task.id)?.frequency ?? null, filter, todayKey,
        ).length, 0),
    ])) as Record<StickyTaskViewFilter, number>;
    return { active, completed, openSubtasks, counts };
  }, [activeListId, listStats, recurrenceByTask, subtasks, subtasksByTask, tasks, todayKey, visibleBoardLists]);

  const boardActiveCount = visibleBoardLists.reduce((total, list) => total + (listStats.get(list.id)?.active ?? 0), 0);

  const calendarTasks = useMemo(
    () => calendarTaskItems(tasks.filter((task) => unarchivedListIds.has(task.listId)), subtasks)
      .sort((a, b) => compareDueSchedules(a, b) || bySortOrder(a, b)),
    [subtasks, tasks, unarchivedListIds],
  );

  const sortForView = useMemo(() => (items: StickyTask[]) => {
    if (taskSortMode === "added") return items.slice().sort(byAddedDesc);
    if (taskSortMode === "due") return items.slice().sort((a, b) => compareTasksForView(a, b, subtasksByTask, taskViewFilter, todayKey));
    return items;
  }, [subtasksByTask, taskSortMode, taskViewFilter, todayKey]);

  const previousColumns = useRef(new Map<string, BoardColumn>());
  const boardColumns = useMemo<BoardColumn[]>(() => {
    const tasksByList = new Map<string, StickyTask[]>(visibleBoardLists.map((list) => [list.id, []]));
    for (const task of tasks) tasksByList.get(task.listId)?.push(task);
    const matchingLists = searchQuery
      ? visibleBoardLists.filter((list) => countTextMatches(list.name, searchQuery) > 0 ||
          (tasksByList.get(list.id) ?? []).some((task) =>
            taskFindText(task, subtasksByTask.get(task.id) ?? NO_SUBTASKS, humanDue(task)).toLowerCase().includes(searchQuery)))
      : [];
    const columns = (matchingLists.length ? matchingLists : visibleBoardLists).map((list) => {
      const listTasks = tasksByList.get(list.id) ?? [];
      const activeTasks = listTasks
        .filter((task) => isActiveOccurrence(task) || (subtasksByTask.get(task.id) ?? NO_SUBTASKS).some((child) => !child.isCompleted))
        .sort(bySortOrder);
      const completedTasks = listTasks
        .filter((task) => task.isCompleted)
        .sort((a, b) => (a.completedSortOrder ?? 0) - (b.completedSortOrder ?? 0) || (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
      return reuseColumn(previousColumns.current.get(list.id), {
        list,
        activeTasks,
        visibleTasks: sortForView(activeTasks.filter((task) => matchingTaskItems(
          task, subtasksByTask.get(task.id) ?? NO_SUBTASKS, recurrenceByTask.get(task.id)?.frequency ?? null, taskViewFilter, todayKey, searchQuery,
        ).length > 0)),
        completedTasks,
        completedCount: listStats.get(list.id)?.completed ?? completedTasks.length,
        completedOpen: completedOpenByList[list.id] ?? false,
        pausedRoutines: pausedRoutines.filter((routine) => routine.listId === list.id),
      });
    });
    previousColumns.current = new Map(columns.map((column) => [column.list.id, column]));
    return columns;
  }, [completedOpenByList, listStats, pausedRoutines, recurrenceByTask, searchQuery, sortForView, subtasksByTask, taskViewFilter, tasks, todayKey, visibleBoardLists]);

  const searchMatchCount = useMemo(() => {
    if (!searchQuery) return 0;
    const shown = new Set(visibleBoardLists.map((list) => list.id));
    let count = sortedLists.reduce((total, list) => total + countTextMatches(list.name, searchQuery), 0);
    for (const task of tasks) {
      if (!shown.has(task.listId)) continue;
      for (const text of [task.title, task.details, humanDue(task)]) count += countTextMatches(text, searchQuery);
      for (const subtask of subtasksByTask.get(task.id) ?? NO_SUBTASKS) count += countTextMatches(subtask.title, searchQuery);
    }
    return count;
  }, [searchQuery, sortedLists, subtasksByTask, tasks, visibleBoardLists]);

  // Everything the current query touches, flattened into a jump list:
  // matching lists first, then matching tasks in board order.
  const searchResults = useMemo<SearchResultItem[]>(() => {
    if (!searchQuery) return [];
    const listResults = visibleBoardLists
      .filter((list) => countTextMatches(list.name, searchQuery) > 0)
      .map((list): SearchResultItem => ({
        key: `list:${list.id}`, kind: "list", listId: list.id, taskId: null, title: list.name,
        detail: `List · ${listStats.get(list.id)?.active ?? 0} active`, color: list.color, isCompleted: false,
      }));
    const taskResults = visibleBoardLists.flatMap((list) => tasks
      .filter((task) => task.listId === list.id)
      .sort(bySortOrder)
      .flatMap((task): SearchResultItem[] => {
        const dueLabel = humanDue(task);
        if (!taskFindText(task, subtasksByTask.get(task.id) ?? NO_SUBTASKS, dueLabel).toLowerCase().includes(searchQuery)) return [];
        return [{
          key: `task:${task.id}`, kind: "task", listId: list.id, taskId: task.id, title: task.title,
          detail: [list.name, dueLabel, task.isCompleted ? "Done" : null].filter(Boolean).join(" · "),
          color: task.color, isCompleted: task.isCompleted,
        }];
      }));
    return [...listResults, ...taskResults].slice(0, 80);
  }, [listStats, searchQuery, subtasksByTask, tasks, visibleBoardLists]);

  const pulse = useMemo<WorkspacePulse>(() => {
    const active = tasks.filter((task) => unarchivedListIds.has(task.listId) && isActiveOccurrence(task));
    const activeIds = new Set(tasks.filter((task) => unarchivedListIds.has(task.listId)).map((task) => task.id));
    const completedCount = unarchivedLists.reduce((total, list) => total + (listStats.get(list.id)?.completed ?? 0), 0);
    const busiest = unarchivedLists.slice()
      .sort((a, b) => (listStats.get(b.id)?.active ?? 0) - (listStats.get(a.id)?.active ?? 0) || bySortOrder(a, b))[0] ?? null;
    return {
      activeCount: active.length,
      completedCount,
      dueTodayCount: active.filter((task) => task.dueDate === todayKey).length,
      overdueCount: active.filter((task) => task.dueDate && task.dueDate < todayKey).length,
      recurringCount: active.filter((task) => recurrenceByTask.has(task.id)).length,
      openSubtasksCount: subtasks.filter((subtask) => activeIds.has(subtask.taskId) && !subtask.isCompleted).length,
      // Days a routine was missed are neither open nor done, so they are left out.
      completionRate: active.length + completedCount ? Math.round((completedCount / (active.length + completedCount)) * 100) : 0,
      focusTasks: active.slice().sort((a, b) => compareDueSchedules(a, b) || bySortOrder(a, b)).slice(0, 3).map((task) => ({
        id: task.id,
        title: task.title,
        listName: listById.get(task.listId)?.name ?? "No list",
        dueLabel: humanDue(task),
        color: task.color,
        openSubtasks: (subtasksByTask.get(task.id) ?? NO_SUBTASKS).filter((subtask) => !subtask.isCompleted).length,
        isRecurring: recurrenceByTask.has(task.id),
        isOverdue: Boolean(task.dueDate && task.dueDate < todayKey),
      })),
      busiestListName: busiest?.name ?? null,
      busiestListActiveCount: busiest ? listStats.get(busiest.id)?.active ?? 0 : 0,
    };
  }, [listById, listStats, recurrenceByTask, subtasks, subtasksByTask, tasks, todayKey, unarchivedListIds, unarchivedLists]);

  return {
    searchQuery, unarchivedLists, archivedLists, visibleBoardLists, unarchivedListIds, listById,
    activeListId, activeList, subtasksByTask, recurrenceByTask, recurringTaskIds, listStats, scope, boardActiveCount,
    calendarTasks, sortForView, boardColumns, searchMatchCount, searchResults, pulse,
  };
}

export type BoardModel = ReturnType<typeof useBoardModel>;
