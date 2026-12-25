import { isActiveOccurrence } from "@sticky/domain";
import { compareDueSchedules } from "@/lib/sticky/task-order";
import { bySortOrder, humanDue, plural } from "@/lib/sticky/workspace-helpers";
import type { StickyTask, StickyTaskSortMode, StickyTaskViewFilter, StickyWorkspaceData } from "@/types/sticky";
import { TASK_SORT_LABELS, TASK_VIEW_LABELS, TASK_VIEW_ORDER } from "./labels";
import type { CommandItem } from "./types";
import type { BoardModel } from "./useBoardModel";

export type CommandHandlers = {
  startNewTask: () => void;
  focusSearch: () => void;
  openOverview: () => void;
  createList: () => void;
  renameList: (listId: string) => void;
  toggleCompletedPile: (listId: string) => void;
  requestClearCompleted: (listId: string) => void;
  completeTask: (taskId: string) => void;
  restoreTask: (taskId: string) => void;
  duplicateTask: (taskId: string) => void;
  requestDeleteTask: (taskId: string) => void;
  setTaskViewFilter: (filter: StickyTaskViewFilter) => void;
  setTaskSortMode: (mode: StickyTaskSortMode) => void;
  switchList: (listId: string) => void;
  openTask: (taskId: string) => void;
};

const SORT_COMMANDS: Array<{ mode: StickyTaskSortMode; title: string; detail: string; keywords: string }> = [
  { mode: "custom", title: `Sort by ${TASK_SORT_LABELS.custom.toLowerCase()} order`, detail: "Use your saved order", keywords: "sort order custom manual reorder" },
  { mode: "due", title: `Sort by ${TASK_SORT_LABELS.due.toLowerCase()}`, detail: "Earliest scheduled tasks first", keywords: "sort order due date schedule time" },
  { mode: "added", title: `Sort by ${TASK_SORT_LABELS.added.toLowerCase()}`, detail: "Newest captured tasks first", keywords: "sort order date added created newest recent" },
];

/** Everything the command center can do right now, in the order it lists them. */
export function buildCommands({ workspace, board, selectedTask, sortMode, handlers }: {
  workspace: StickyWorkspaceData;
  board: BoardModel;
  selectedTask: StickyTask | null;
  sortMode: StickyTaskSortMode;
  handlers: CommandHandlers;
}): CommandItem[] {
  const { activeList, listStats, listById, subtasksByTask, recurrenceByTask, unarchivedLists, unarchivedListIds } = board;
  const completedCount = activeList ? listStats.get(activeList.id)?.completed ?? 0 : 0;
  const completedOpen = activeList ? workspace.preferences.completedOpenByList[activeList.id] ?? false : false;
  const items: CommandItem[] = [
    {
      id: "action-capture", kind: "action", title: "Capture a new task",
      detail: activeList ? `Add to ${activeList.name}` : "Focus the quick capture tray",
      keywords: "new add quick capture task sticky n", run: handlers.startNewTask,
    },
    {
      id: "action-search", kind: "action", title: "Find in workspace", detail: "Highlight tasks, lists, and subtasks",
      keywords: "find search highlight workspace page current list", run: handlers.focusSearch,
    },
    {
      id: "action-overview", kind: "action", title: "Open command deck", detail: "Full-screen workspace overview",
      keywords: "overview command deck dashboard hud radar stats o", run: handlers.openOverview,
    },
    { id: "action-new-list", kind: "action", title: "Create a list", detail: "Open the list editor", keywords: "new list create", run: handlers.createList },
  ];

  if (activeList) {
    items.push(
      { id: "action-rename-list", kind: "action", title: "Rename current list", detail: activeList.name, keywords: "rename edit list current", run: () => handlers.renameList(activeList.id) },
      {
        id: "action-completed", kind: "action", title: completedOpen ? "Hide completed pile" : "Open completed pile",
        detail: `${completedCount} completed ${plural(completedCount, "task")}`, keywords: "completed pile done archive show hide",
        run: () => handlers.toggleCompletedPile(activeList.id),
      },
    );
  }

  if (selectedTask) {
    const { id, title: detail } = selectedTask;
    items.push(
      selectedTask.isCompleted
        ? { id: "action-restore-selected", kind: "action", title: "Restore selected task", detail, keywords: "restore uncomplete reopen selected sticky task", run: () => handlers.restoreTask(id) }
        : { id: "action-complete-selected", kind: "action", title: "Complete selected task", detail, keywords: "complete done finish selected sticky task", run: () => handlers.completeTask(id) },
      { id: "action-duplicate-selected", kind: "action", title: "Duplicate selected task", detail, keywords: "copy duplicate selected sticky task template", run: () => handlers.duplicateTask(id) },
      { id: "action-delete-selected", kind: "action", title: "Delete selected task", detail, keywords: "delete remove trash selected sticky task", run: () => handlers.requestDeleteTask(id) },
    );
  }

  if (activeList && completedCount) {
    items.push({
      id: "action-clear-completed", kind: "action", title: "Clear completed pile",
      detail: `${completedCount} completed ${plural(completedCount, "task")}`, keywords: "clear delete completed pile archive done",
      run: () => handlers.requestClearCompleted(activeList.id),
    });
  }

  for (const filter of TASK_VIEW_ORDER) {
    items.push({
      id: `view-${filter}`, kind: "action", title: `Show ${TASK_VIEW_LABELS[filter].toLowerCase()} tasks`,
      detail: `${board.scope.counts[filter]} in ${activeList?.name ?? "All tasks"}`,
      keywords: `view filter ${filter} ${TASK_VIEW_LABELS[filter]}`, run: () => handlers.setTaskViewFilter(filter),
    });
  }
  for (const { mode, title, detail, keywords } of SORT_COMMANDS) {
    items.push({ id: `sort-${mode}`, kind: "action", title, detail: sortMode === mode ? "Already active" : detail, keywords, run: () => handlers.setTaskSortMode(mode) });
  }
  for (const list of unarchivedLists) {
    const stats = listStats.get(list.id) ?? { active: 0, completed: 0 };
    items.push({
      id: `list-${list.id}`, kind: "list", title: list.name, detail: `${stats.active} active, ${stats.completed} completed`,
      keywords: `open switch list ${list.name}`, color: list.color, run: () => handlers.switchList(list.id),
    });
  }

  const openTasks = workspace.tasks
    .filter((task) => unarchivedListIds.has(task.listId) && isActiveOccurrence(task))
    .sort((a, b) => compareDueSchedules(a, b) || bySortOrder(a, b));
  for (const task of openTasks) {
    const listName = listById.get(task.listId)?.name ?? "No list";
    const openSubtasks = (subtasksByTask.get(task.id) ?? []).filter((subtask) => !subtask.isCompleted).length;
    items.push({
      id: `task-${task.id}`, kind: "task", title: task.title,
      detail: [
        listName,
        humanDue(task),
        openSubtasks ? `${openSubtasks} open ${plural(openSubtasks, "subtask")}` : null,
        recurrenceByTask.has(task.id) ? "Repeats" : null,
      ].filter(Boolean).join(" - "),
      keywords: `open sticky task ${task.title} ${task.details} ${listName}`, color: task.color, run: () => handlers.openTask(task.id),
    });
  }
  return items;
}
