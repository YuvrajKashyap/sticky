import { arrayMove } from "@dnd-kit/sortable";
import { format } from "date-fns";
import { isActiveOccurrence, monthlyOccurrence, occurrenceLocalDay, occurrenceStatus, parentDueDateIssue, reconcileParentDueDate } from "@sticky/domain";
import { recurrenceToDb, subtaskToDb, taskToDb } from "@/lib/sticky/mappers";
import type { QuickCaptureIntent } from "@/lib/sticky/quick-capture";
import { recurrenceUsesMonthDay, startDayOfWeek, startMonthDay } from "@/lib/sticky/recurrence-labels";
import { recurrenceInsertPayload, subtaskInsertPayload, taskInsertPayload } from "@/lib/sticky/restore-deleted-tasks";
import { orderLike } from "@/lib/sticky/task-order";
import { bySortOrder, createId, humanDate, listInsertPayload, localDateKey, nextCompletedSortOrder, nextSortOrder, nowIso, plural } from "@/lib/sticky/workspace-helpers";
import type { StickyColor, StickyList, StickyRecurrenceRule, StickySubtask, StickyTask, StickyWorkspaceData } from "@/types/sticky";
import type { QuickCaptureDraft } from "./types";
import type { ToastInput } from "./useToasts";
import type { WorkspaceChange, WorkspaceStore } from "./useWorkspaceStore";

export type DeleteScope = "task" | "occurrence" | "routine";

type Context = Pick<WorkspaceStore, "getWorkspace" | "commit"> & {
  pushToast: (toast: ToastInput) => void;
  /** Called when a task leaves the screen, so open details can close with it. */
  onTasksRemoved: (ids: ReadonlySet<string>, showInstead?: string) => void;
};

type Row = { id: string };

/** Adds rows back without duplicating any that already returned. */
function withRows<T extends Row>(rows: T[], restored: T[]) {
  const present = new Set(rows.map((row) => row.id));
  return [...rows, ...restored.filter((row) => !present.has(row.id))];
}

function patchRow<T extends Row>(rows: T[], id: string, patch: Partial<T>) {
  return rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
}

/** The part of a patch that really changes something, and how to reverse it. */
function difference<T extends object>(row: T, patch: Partial<T>) {
  const next: Partial<T> = {};
  const previous: Partial<T> = {};
  for (const key of Object.keys(patch) as Array<keyof T>) {
    if (JSON.stringify(row[key] ?? null) === JSON.stringify(patch[key] ?? null)) continue;
    next[key] = patch[key];
    previous[key] = row[key];
  }
  return Object.keys(next).length ? { next, previous } : null;
}

function activeInList(state: StickyWorkspaceData, listId: string) {
  return state.tasks.filter((task) => task.listId === listId && isActiveOccurrence(task)).sort(bySortOrder);
}

function childrenOf(state: StickyWorkspaceData, taskId: string) {
  return state.subtasks.filter((subtask) => subtask.taskId === taskId).sort(bySortOrder);
}

export function ruleForTask(state: StickyWorkspaceData, task: StickyTask) {
  return state.recurrenceRules.find((rule) => (task.routineId ? rule.id === task.routineId : rule.taskId === task.id)) ?? null;
}

function applyOrder<T extends Row & { sortOrder: number }>(rows: T[], orderedIds: string[]) {
  const position = new Map(orderedIds.map((id, index) => [id, (index + 1) * 1000]));
  return rows.map((row) => {
    const sortOrder = position.get(row.id);
    return sortOrder === undefined || sortOrder === row.sortOrder ? row : { ...row, sortOrder };
  });
}

function activeLists(state: StickyWorkspaceData) {
  return state.lists.filter((list) => !list.archivedAt).sort(bySortOrder);
}

/** Which ordered group of rows an undo puts something back into. */
type Sequence =
  | { kind: "tasks"; listId: string }
  | { kind: "subtasks"; taskId: string }
  | { kind: "lists" };

function sequenceIds(state: StickyWorkspaceData, sequence: Sequence) {
  const rows = sequence.kind === "tasks"
    ? activeInList(state, sequence.listId)
    : sequence.kind === "subtasks" ? childrenOf(state, sequence.taskId) : activeLists(state);
  return rows.map((row) => row.id);
}

/**
 * Returning a row can land it in the wrong place if its neighbours were
 * reordered and renumbered since. This also puts it back between the same ones.
 */
function returnInPlace(before: StickyWorkspaceData, sequences: Sequence[], undo: { update: WorkspaceChange["update"]; save: WorkspaceChange["save"] }) {
  const earlier = sequences.map((sequence) => ({ sequence, ids: sequenceIds(before, sequence) }));
  let corrections: { sequence: Sequence; ids: string[] }[] = [];
  return {
    update: (current: StickyWorkspaceData) => {
      let next = undo.update(current);
      corrections = [];
      if (next === current) return next;
      for (const { sequence, ids } of earlier) {
        const now = sequenceIds(next, sequence);
        const wanted = orderLike(now, ids);
        if (now.join() === wanted.join()) continue;
        corrections.push({ sequence, ids: wanted });
        next = sequence.kind === "tasks"
          ? { ...next, tasks: applyOrder(next.tasks, wanted) }
          : sequence.kind === "subtasks"
            ? { ...next, subtasks: applyOrder(next.subtasks, wanted) }
            : { ...next, lists: applyOrder(next.lists, wanted) };
      }
      return next;
    },
    save: (async (client) => {
      const result = await undo.save(client);
      if ((result as { error?: unknown } | null)?.error) return result;
      // The row itself is back. If only its position is refused, the next
      // refresh shows the server's order rather than failing the undo.
      for (const { sequence, ids } of corrections) {
        if (sequence.kind === "tasks") await client.rpc("reorder_tasks", { p_list_id: sequence.listId, p_task_ids: ids });
        else if (sequence.kind === "subtasks") await client.rpc("reorder_subtasks", { p_task_id: sequence.taskId, p_subtask_ids: ids });
        else await client.rpc("reorder_lists", { p_list_ids: ids });
      }
      return result;
    }) as WorkspaceChange["save"],
  };
}

/**
 * Every change to tasks, subtasks, repeats and lists. Actions always read the
 * latest workspace, so quick successive changes can never overwrite each other.
 */
export function createWorkspaceActions({ getWorkspace, commit, pushToast, onTasksRemoved }: Context) {
  /** What a pause took off the screen, so Resume shows it again at once. */
  const heldByPause = new Map<string, StickyTask[]>();
  const findTask = (id: string) => getWorkspace().tasks.find((task) => task.id === id) ?? null;

  function createTask(input: {
    intent: QuickCaptureIntent;
    draft: QuickCaptureDraft;
    list: StickyList;
    onPutBack: () => void;
  }): StickyTask {
    const state = getWorkspace();
    const { intent, draft, list } = input;
    // Composer fields win over parsed ones; a bare time implies today.
    const dueTime = draft.dueTime || intent.dueTime;
    let dueDate = draft.dueDate || intent.dueDate || (dueTime ? localDateKey() : null);
    const repeat = draft.repeat;
    if (repeat?.frequency === "monthly" && repeat.monthDays?.length) {
      const start = dueDate ?? localDateKey();
      dueDate = monthlyOccurrence(start, repeat.interval, repeat.monthDays, new Date(`${start}T00:00:00Z`), true)?.toISOString().slice(0, 10) ?? start;
    }
    const timestamp = nowIso();
    const task: StickyTask = {
      id: createId(),
      userId: state.user.id,
      listId: list.id,
      title: intent.title.trim(),
      details: draft.details.trim(),
      color: list.color,
      dueDate,
      dueTime,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago",
      isCompleted: false,
      completedAt: null,
      sortOrder: nextSortOrder(activeInList(state, list.id)),
      completedSortOrder: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const startsOn = dueDate ?? localDateKey();
    const rule: StickyRecurrenceRule | null = repeat
      ? {
          id: createId(),
          userId: state.user.id,
          taskId: task.id,
          frequency: repeat.frequency,
          intervalCount: Math.max(1, repeat.interval),
          daysOfWeek: repeat.frequency === "weekly"
            ? repeat.daysOfWeek.length
              ? [...new Set(repeat.daysOfWeek)].sort((a, b) => a - b)
              : [startDayOfWeek(startsOn)]
            : [],
          monthDays: repeat.frequency === "monthly" ? repeat.monthDays ?? [] : [],
          monthDay: recurrenceUsesMonthDay(repeat.frequency) ? startMonthDay(startsOn) : null,
          startsOn,
          endType: "never",
          endDate: null,
          occurrenceCount: null,
          timezone: task.timezone,
          paused: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        }
      : null;
    void addTasks({ label: "Task", title: "Task added", task, rule, recover: { actionLabel: "Put it back", run: input.onPutBack } });
    return task;
  }

  /** Shared by quick add and duplicate; its undo removes exactly what it added. */
  function addTasks({ label, title, task, subtasks = [], rule, announce = false, recover, copyOf }: {
    label: string;
    title: string;
    task: StickyTask;
    subtasks?: StickySubtask[];
    rule: StickyRecurrenceRule | null;
    announce?: boolean;
    recover?: { actionLabel: string; run: () => void };
    copyOf?: string;
  }) {
    const undoId = createId();
    return commit({
      label,
      recover,
      update: (state) => ({
        ...state,
        tasks: [...state.tasks, task],
        subtasks: subtasks.length ? [...state.subtasks, ...subtasks] : state.subtasks,
        recurrenceRules: rule ? [...state.recurrenceRules, rule] : state.recurrenceRules,
      }),
      save: async (client) => {
        const taskResult = await client.from("tasks").insert(taskInsertPayload(task));
        if (taskResult.error) return taskResult;
        if (subtasks.length) {
          const result = await client.from("subtasks").insert(subtasks.map(subtaskInsertPayload));
          if (result.error) return result;
        }
        return rule ? client.from("task_recurrence_rules").insert(recurrenceInsertPayload(rule)) : taskResult;
      },
      undo: {
        title,
        body: task.title,
        announce,
        update: (state) => {
          const removed = new Set(state.tasks.filter((item) => item.id === task.id || (rule && item.routineId === rule.id)).map((item) => item.id));
          return {
            ...state,
            tasks: state.tasks.filter((item) => !removed.has(item.id)),
            subtasks: state.subtasks.filter((item) => !removed.has(item.taskId)),
            recurrenceRules: rule ? state.recurrenceRules.filter((item) => item.id !== rule.id) : state.recurrenceRules,
          };
        },
        save: (client) => client.rpc("delete_task_with_undo", { p_undo_id: undoId, p_task_id: task.id, p_scope: rule ? "routine" : "task" }),
        after: () => onTasksRemoved(new Set([task.id]), copyOf),
      },
    });
  }

  function updateTask(taskId: string, patch: Partial<StickyTask>) {
    const state = getWorkspace();
    const task = findTask(taskId);
    if (!task) return;
    const change = difference(task, patch.dueDate === null ? { ...patch, dueTime: null } : patch);
    if (!change) return;
    if (change.next.dueDate !== undefined) {
      const issue = parentDueDateIssue(change.next.dueDate, childrenOf(state, taskId).map((subtask) => subtask.dueDate));
      if (issue) {
        pushToast(issue.code === "undated_child"
          ? { title: "Date every step first", body: "One of the subtasks has no date yet. Give it one, then set the task date." }
          : { title: "Task deadline stays after its steps", body: `A subtask is due ${humanDate(issue.latestChildDue)}. Move that step first, or choose the same or a later date.` });
        return;
      }
    }
    const { next, previous } = change;
    void commit({
      label: "Task",
      update: (current) => ({ ...current, tasks: patchRow(current.tasks, taskId, { ...next, updatedAt: nowIso() }) }),
      save: (client) => client.from("tasks").update(taskToDb(next)).eq("id", taskId),
      undo: {
        title: "Task updated",
        body: next.title ?? task.title,
        update: (current) => ({ ...current, tasks: patchRow(current.tasks, taskId, { ...previous, updatedAt: nowIso() }) }),
        save: (client) => client.from("tasks").update(taskToDb(previous)).eq("id", taskId),
      },
    });
  }

  function saveTaskOrder(listId: string, orderedIds: string[]) {
    const previousIds = activeInList(getWorkspace(), listId).map((task) => task.id);
    if (previousIds.join() === orderedIds.join()) return;
    const currentLike = (ids: string[]) => orderLike(activeInList(getWorkspace(), listId).map((task) => task.id), ids);
    let restored: string[] = [];
    void commit({
      label: "Task order",
      update: (state) => ({ ...state, tasks: applyOrder(state.tasks, orderedIds) }),
      save: (client) => client.rpc("reorder_tasks", { p_list_id: listId, p_task_ids: orderedIds }),
      undo: {
        title: "Tasks reordered",
        update: (state) => {
          restored = currentLike(previousIds);
          return { ...state, tasks: applyOrder(state.tasks, restored) };
        },
        save: (client) => client.rpc("reorder_tasks", { p_list_id: listId, p_task_ids: restored }),
      },
    });
  }

  /** Moves a task to another list, landing exactly where it was dropped. */
  function placeTask(taskId: string, listId: string, orderedIds?: string[]) {
    const state = getWorkspace();
    const task = findTask(taskId);
    const target = state.lists.find((list) => list.id === listId);
    if (!task || !target) return;
    if (task.listId === listId) {
      if (orderedIds) saveTaskOrder(listId, orderedIds);
      return;
    }
    const sourceListId = task.listId;
    const sourceIds = activeInList(state, sourceListId).map((item) => item.id);
    const targetIds = orderedIds ?? [...activeInList(state, listId).map((item) => item.id), taskId];
    let restored: string[] = [];

    void commit({
      label: "Task move",
      update: (current) => {
        const moved = patchRow(current.tasks, taskId, {
          listId,
          updatedAt: nowIso(),
          ...(task.isCompleted ? { completedSortOrder: nextCompletedSortOrder(current.tasks.filter((item) => item.listId === listId && item.isCompleted)) } : {}),
        });
        return { ...current, tasks: task.isCompleted ? moved : applyOrder(moved, targetIds) };
      },
      save: (client) => task.isCompleted
        ? client.rpc("move_task", { p_task_id: taskId, p_target_list_id: listId })
        : client.rpc("move_task_to_position", { p_task_id: taskId, p_target_list_id: listId, p_task_ids: targetIds }),
      undo: {
        title: `Moved to ${target.name}`,
        body: task.title,
        announce: true,
        update: (current) => {
          const moved = patchRow(current.tasks, taskId, { listId: sourceListId, completedSortOrder: task.completedSortOrder, updatedAt: nowIso() });
          restored = orderLike(activeInList({ ...current, tasks: moved }, sourceListId).map((item) => item.id), sourceIds);
          return { ...current, tasks: task.isCompleted ? moved : applyOrder(moved, restored) };
        },
        save: (client) => task.isCompleted
          ? client.rpc("move_task", { p_task_id: taskId, p_target_list_id: sourceListId })
          : client.rpc("move_task_to_position", { p_task_id: taskId, p_target_list_id: sourceListId, p_task_ids: restored }),
      },
    });
  }

  function completedPatch(state: StickyWorkspaceData, task: StickyTask): Partial<StickyTask> {
    const completedAt = nowIso();
    const rule = ruleForTask(state, task);
    return {
      routineId: task.routineId ?? rule?.id,
      scheduledDate: task.scheduledDate ?? (rule ? task.dueDate ?? rule.startsOn : null),
      isCompleted: true,
      completedAt,
      occurrenceStatus: task.routineId || rule ? "completed" : task.occurrenceStatus,
      completedSortOrder: nextCompletedSortOrder(state.tasks.filter((item) => item.listId === task.listId && item.isCompleted)),
      version: (task.version ?? 1) + 1,
      updatedAt: completedAt,
    };
  }

  function restoredPatch(state: StickyWorkspaceData, task: StickyTask, sortOrder?: number): Partial<StickyTask> {
    return {
      isCompleted: false,
      occurrenceStatus: task.routineId ? occurrenceStatus({ ...task, isCompleted: false, occurrenceStatus: "pending" }) : task.occurrenceStatus,
      completedAt: null,
      completedSortOrder: null,
      sortOrder: sortOrder ?? nextSortOrder(activeInList(state, task.listId)),
      version: (task.version ?? 1) + 1,
      updatedAt: nowIso(),
    };
  }

  function setCompleted(taskId: string, completed: boolean) {
    const before = getWorkspace();
    const task = findTask(taskId);
    if (!task || task.isCompleted === completed) return;
    const change = (value: boolean) => (state: StickyWorkspaceData) => {
      const current = state.tasks.find((item) => item.id === taskId);
      if (!current || current.isCompleted === value) return state;
      const patch = value ? completedPatch(state, current) : restoredPatch(state, current, completed ? task.sortOrder : undefined);
      return { ...state, tasks: patchRow(state.tasks, taskId, patch) };
    };
    void commit({
      label: completed ? "Task completion" : "Task restore",
      update: change(completed),
      save: (client) => client.rpc("set_task_completed", { p_task_id: taskId, p_completed: completed }),
      undo: {
        title: completed ? "Task completed" : "Task restored",
        body: task.title,
        announce: completed,
        ...returnInPlace(before, [{ kind: "tasks", listId: task.listId }], {
          update: change(!completed),
          save: (client) => client.rpc("set_task_completed", { p_task_id: taskId, p_completed: !completed }),
        }),
      },
    });
  }

  function deleteTask(taskId: string, scope: DeleteScope) {
    const state = getWorkspace();
    const task = findTask(taskId);
    if (!task) return;
    const rule = ruleForTask(state, task);
    const routineId = rule?.id ?? task.routineId;
    const removed = new Set(state.tasks
      .filter((item) => item.id === taskId || (scope === "routine" && routineId && item.routineId === routineId && isActiveOccurrence(item)))
      .map((item) => item.id));
    // Removing one day of a repeat leaves the repeat itself alone.
    removeTasks({
      label: "Task delete",
      title: scope === "routine" ? "Repeat stopped" : "Task deleted",
      body: task.title,
      removed,
      removedRules: scope === "occurrence" ? new Set() : new Set(state.recurrenceRules.filter((item) => item.id === rule?.id).map((item) => item.id)),
      save: (undoId) => (client) => client.rpc("delete_task_with_undo", { p_undo_id: undoId, p_task_id: taskId, p_scope: scope }),
    });
  }

  function removeTasks({ label, title, body, removed, removedRules, save }: {
    label: string;
    title: string;
    body?: string;
    removed: Set<string>;
    removedRules: Set<string>;
    save: (undoId: string) => NonNullable<Parameters<typeof commit>[0]["save"]>;
  }) {
    const state = getWorkspace();
    const undoId = createId();
    const tasks = state.tasks.filter((task) => removed.has(task.id));
    const subtasks = state.subtasks.filter((subtask) => removed.has(subtask.taskId));
    const rules = state.recurrenceRules.filter((rule) => removedRules.has(rule.id));
    void commit({
      label,
      update: (current) => ({
        ...current,
        tasks: current.tasks.filter((task) => !removed.has(task.id)),
        subtasks: current.subtasks.filter((subtask) => !removed.has(subtask.taskId)),
        recurrenceRules: current.recurrenceRules.filter((rule) => !removedRules.has(rule.id)),
      }),
      save: save(undoId),
      undo: {
        title,
        body,
        announce: true,
        ...returnInPlace(state, [...new Set(tasks.map((task) => task.listId))].map((listId) => ({ kind: "tasks", listId })), {
          update: (current) => ({
            ...current,
            tasks: withRows(current.tasks, tasks),
            subtasks: withRows(current.subtasks, subtasks),
            recurrenceRules: withRows(current.recurrenceRules, rules),
          }),
          save: (client) => client.rpc("restore_deleted", { p_undo_id: undoId }),
        }),
      },
    });
    onTasksRemoved(removed);
  }

  function clearCompleted(listId: string) {
    const removed = new Set(getWorkspace().tasks.filter((task) => task.listId === listId && task.isCompleted).map((task) => task.id));
    if (!removed.size) return;
    removeTasks({
      label: "Clear completed",
      title: "Completed pile cleared",
      body: `${removed.size} ${plural(removed.size, "task")} removed.`,
      removed,
      removedRules: new Set(),
      save: (undoId) => (client) => client.rpc("clear_completed_with_undo", { p_undo_id: undoId, p_list_id: listId }),
    });
  }

  function duplicateTask(taskId: string): StickyTask | null {
    const state = getWorkspace();
    const task = findTask(taskId);
    if (!task) return null;
    const timestamp = nowIso();
    const duplicate: StickyTask = {
      ...task,
      id: createId(),
      title: `${task.title} copy`,
      routineId: null,
      scheduledDate: null,
      occurrenceStatus: null,
      isCompleted: false,
      completedAt: null,
      completedSortOrder: null,
      version: 1,
      sortOrder: nextSortOrder(activeInList(state, task.listId)),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const subtasks = childrenOf(state, taskId).map((subtask, index) => ({
      ...subtask,
      id: createId(),
      taskId: duplicate.id,
      isCompleted: false,
      completedAt: null,
      version: 1,
      sortOrder: (index + 1) * 1000,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    const source = ruleForTask(state, task);
    const rule = source && !subtasks.length
      ? { ...source, id: createId(), taskId: duplicate.id, startsOn: duplicate.dueDate ?? source.startsOn, createdAt: timestamp, updatedAt: timestamp }
      : null;
    void addTasks({ label: "Task duplicate", title: "Task duplicated", task: duplicate, subtasks, rule, announce: true, copyOf: taskId });
    return duplicate;
  }

  function addSubtask(taskId: string, title: string) {
    const state = getWorkspace();
    const task = findTask(taskId);
    const trimmed = title.trim();
    if (!task || !trimmed) return;
    if (ruleForTask(state, task)) {
      pushToast({ title: "Repeating tasks stay simple", body: "Turn off Repeat before adding subtasks." });
      return;
    }
    const timestamp = nowIso();
    const subtask: StickySubtask = {
      id: createId(),
      userId: state.user.id,
      taskId,
      title: trimmed,
      // A new step is due with its task, so adding one never clears the date.
      dueDate: task.dueDate,
      isCompleted: false,
      completedAt: null,
      sortOrder: nextSortOrder(childrenOf(state, taskId)),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    void commit({
      label: "Subtask",
      update: (current) => ({ ...current, subtasks: [...current.subtasks, subtask] }),
      save: (client) => client.from("subtasks").insert(subtaskInsertPayload(subtask)),
      undo: {
        title: "Subtask added",
        body: trimmed,
        update: (current) => ({ ...current, subtasks: current.subtasks.filter((item) => item.id !== subtask.id) }),
        save: (client) => client.from("subtasks").delete().eq("id", subtask.id),
      },
    });
  }

  function updateSubtask(subtaskId: string, patch: Partial<StickySubtask>) {
    const state = getWorkspace();
    const subtask = state.subtasks.find((item) => item.id === subtaskId);
    const parent = subtask ? findTask(subtask.taskId) : null;
    const change = subtask ? difference(subtask, patch) : null;
    if (!subtask || !parent || !change) return;
    const { next, previous } = change;
    const siblingDates = childrenOf(state, parent.id).map((item) => (item.id === subtaskId ? next.dueDate ?? null : item.dueDate));
    const parentDate = next.dueDate === undefined ? parent.dueDate : reconcileParentDueDate(parent.dueDate, siblingDates);
    const parentPatch = parentDate === parent.dueDate ? null : { dueDate: parentDate, dueTime: parentDate === null ? null : parent.dueTime };
    const write = (values: Partial<StickySubtask>, parentValues: Partial<StickyTask> | null) => (current: StickyWorkspaceData) => ({
      ...current,
      subtasks: patchRow(current.subtasks, subtaskId, { ...values, updatedAt: nowIso() }),
      tasks: parentValues ? patchRow(current.tasks, parent.id, { ...parentValues, updatedAt: nowIso() }) : current.tasks,
    });
    const toggled = next.isCompleted !== undefined;
    void commit({
      label: "Subtask",
      update: write(next, parentPatch),
      save: (client) => client.from("subtasks").update(subtaskToDb(next)).eq("id", subtaskId),
      undo: {
        title: toggled ? (next.isCompleted ? "Subtask completed" : "Subtask restored") : "Subtask updated",
        body: next.title ?? subtask.title,
        announce: Boolean(next.isCompleted),
        update: write(previous, parentPatch ? { dueDate: parent.dueDate, dueTime: parent.dueTime } : null),
        save: async (client) => {
          const result = await client.from("subtasks").update(subtaskToDb(previous)).eq("id", subtaskId);
          return result.error || !parentPatch
            ? result
            : client.from("tasks").update(taskToDb({ dueDate: parent.dueDate, dueTime: parent.dueTime })).eq("id", parent.id);
        },
      },
    });
    if (parentPatch) {
      pushToast({
        title: "Task date adjusted",
        body: parentDate
          ? `Moved to ${humanDate(parentDate)} so it stays on or after its subtasks.`
          : "The task has no date now because one of its subtasks has none.",
      });
    }
  }

  function saveSubtaskOrder(taskId: string, orderedIds: string[]) {
    const previousIds = childrenOf(getWorkspace(), taskId).map((subtask) => subtask.id);
    if (previousIds.join() === orderedIds.join()) return;
    let restored: string[] = [];
    void commit({
      label: "Subtask order",
      update: (state) => ({ ...state, subtasks: applyOrder(state.subtasks, orderedIds) }),
      save: (client) => client.rpc("reorder_subtasks", { p_task_id: taskId, p_subtask_ids: orderedIds }),
      undo: {
        title: "Subtasks reordered",
        update: (state) => {
          restored = orderLike(childrenOf(state, taskId).map((subtask) => subtask.id), previousIds);
          return { ...state, subtasks: applyOrder(state.subtasks, restored) };
        },
        save: (client) => client.rpc("reorder_subtasks", { p_task_id: taskId, p_subtask_ids: restored }),
      },
    });
  }

  function deleteSubtask(subtaskId: string) {
    const before = getWorkspace();
    const subtask = before.subtasks.find((item) => item.id === subtaskId);
    if (!subtask) return;
    void commit({
      label: "Subtask delete",
      update: (state) => ({ ...state, subtasks: state.subtasks.filter((item) => item.id !== subtaskId) }),
      save: (client) => client.from("subtasks").delete().eq("id", subtaskId),
      undo: {
        title: "Subtask deleted",
        body: subtask.title,
        announce: true,
        ...returnInPlace(before, [{ kind: "subtasks", taskId: subtask.taskId }], {
          update: (state) => state.tasks.some((task) => task.id === subtask.taskId)
            ? { ...state, subtasks: withRows(state.subtasks, [subtask]) }
            : state,
          save: (client) => client.from("subtasks").insert(subtaskInsertPayload(subtask)),
        }),
      },
    });
  }

  function setRepeating(taskId: string, enabled: boolean) {
    const state = getWorkspace();
    const task = findTask(taskId);
    if (!task) return;
    const existing = ruleForTask(state, task);
    if (enabled === Boolean(existing)) return;
    if (enabled && childrenOf(state, taskId).length) {
      pushToast({ title: "Repeating tasks cannot have subtasks", body: "Remove the subtasks first, then turn on Repeat." });
      return;
    }
    const timestamp = nowIso();
    const startsOn = task.dueDate ?? localDateKey();
    const rule: StickyRecurrenceRule = existing ?? {
      id: createId(),
      userId: state.user.id,
      taskId,
      frequency: "daily",
      intervalCount: 1,
      daysOfWeek: [],
      monthDay: null,
      monthDays: [],
      startsOn,
      endType: "never",
      endDate: null,
      occurrenceCount: null,
      timezone: task.timezone,
      paused: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const turnOn = {
      update: (current: StickyWorkspaceData) => ({
        ...current,
        recurrenceRules: withRows(current.recurrenceRules, [rule]),
        tasks: existing ? patchRow(current.tasks, taskId, { routineId: task.routineId, scheduledDate: task.scheduledDate, occurrenceStatus: task.occurrenceStatus }) : current.tasks,
      }),
      save: ((client) => client.from("task_recurrence_rules").insert(recurrenceInsertPayload({ ...rule, taskId }))) as Parameters<typeof commit>[0]["save"],
    };
    const turnOff = {
      // The task on screen stays as an ordinary task with the date it had.
      update: (current: StickyWorkspaceData) => ({
        ...current,
        recurrenceRules: current.recurrenceRules.filter((item) => item.id !== rule.id),
        tasks: current.tasks
          .filter((item) => item.id === taskId || item.routineId !== rule.id || !isActiveOccurrence(item))
          .map((item) => (item.id === taskId ? { ...item, routineId: null, scheduledDate: null, occurrenceStatus: null } : item)),
      }),
      save: ((client) => client.from("task_recurrence_rules").delete().eq("id", rule.id)) as Parameters<typeof commit>[0]["save"],
    };
    void commit({
      label: "Repeat",
      ...(enabled ? turnOn : turnOff),
      undo: { title: enabled ? "Repeat turned on" : "Repeat turned off", body: task.title, announce: !enabled, ...(enabled ? turnOff : turnOn) },
    });
  }

  function updateRepeat(ruleId: string, patch: Partial<StickyRecurrenceRule>) {
    const state = getWorkspace();
    const rule = state.recurrenceRules.find((item) => item.id === ruleId);
    const change = rule ? difference(rule, patch) : null;
    if (!rule || !change) return;
    const task = state.tasks.find((item) => item.id === rule.taskId || item.routineId === rule.id);
    const { next, previous } = change;
    if (next.paused && task) {
      setPaused(ruleId, true, { listId: task.listId, title: task.title, color: task.color });
      return;
    }
    const write = (values: Partial<StickyRecurrenceRule>) => (current: StickyWorkspaceData) => ({
      ...current,
      recurrenceRules: patchRow(current.recurrenceRules, ruleId, { ...values, updatedAt: nowIso() }),
    });
    void commit({
      label: "Repeat",
      update: write(next),
      save: (client) => client.from("task_recurrence_rules").update(recurrenceToDb(next)).eq("id", ruleId),
      undo: {
        title: "Repeat updated",
        body: task?.title,
        update: write(previous),
        save: (client) => client.from("task_recurrence_rules").update(recurrenceToDb(previous)).eq("id", ruleId),
      },
    });
  }

  function setPaused(ruleId: string, paused: boolean, details?: { listId: string; title: string; color: StickyColor }) {
    const state = getWorkspace();
    const rule = state.recurrenceRules.find((item) => item.id === ruleId);
    const existing = state.pausedRoutines.find((item) => item.id === ruleId);
    const hidden = paused
      ? state.tasks.filter((item) => rule && (item.routineId === ruleId || item.id === rule.taskId) && isActiveOccurrence(item))
      : heldByPause.get(ruleId) ?? [];
    const routine = existing ?? (details ? { id: ruleId, frequency: rule?.frequency ?? "daily", updatedAt: nowIso(), ...details } : null);
    if (!routine) return;
    if (paused) heldByPause.set(ruleId, hidden);
    const pause = (current: StickyWorkspaceData) => ({
      ...current,
      pausedRoutines: withRows(current.pausedRoutines, [routine]),
      recurrenceRules: patchRow(current.recurrenceRules, ruleId, { paused: true }),
      tasks: current.tasks.filter((item) => !hidden.some((row) => row.id === item.id)),
    });
    const resume = (current: StickyWorkspaceData) => ({
      ...current,
      pausedRoutines: current.pausedRoutines.filter((item) => item.id !== ruleId),
      recurrenceRules: patchRow(current.recurrenceRules, ruleId, { paused: false }),
      tasks: withRows(current.tasks, hidden),
    });
    const save = (value: boolean) => ((client) => client.from("task_recurrence_rules").update({ paused: value }).eq("id", ruleId)) as Parameters<typeof commit>[0]["save"];
    void commit({
      label: paused ? "Pause" : "Resume",
      update: paused ? pause : resume,
      save: save(paused),
      undo: {
        title: paused ? "Repeat paused" : "Repeat resumed",
        body: routine.title,
        announce: true,
        ...returnInPlace(state, paused ? [{ kind: "tasks", listId: routine.listId }] : [], { update: paused ? resume : pause, save: save(!paused) }),
      },
    });
    if (paused) onTasksRemoved(new Set(hidden.map((item) => item.id)));
  }

  function createList(name: string, color: StickyColor): StickyList {
    const state = getWorkspace();
    const timestamp = nowIso();
    const undoId = createId();
    const list: StickyList = {
      id: createId(),
      userId: state.user.id,
      name,
      color,
      sortOrder: nextSortOrder(state.lists),
      isVisibleOnBoard: true,
      archivedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    void commit({
      label: "List",
      update: (current) => ({ ...current, lists: [...current.lists, list], userState: { ...current.userState, selectedListId: list.id } }),
      save: async (client) => {
        const result = await client.from("lists").insert(listInsertPayload(list));
        return result.error ? result : client.from("user_state").update({ selected_list_id: list.id }).eq("user_id", list.userId);
      },
      undo: {
        title: "List created",
        body: name,
        update: (current) => ({
          ...current,
          lists: current.lists.filter((item) => item.id !== list.id),
          tasks: current.tasks.filter((task) => task.listId !== list.id),
          userState: { ...current.userState, selectedListId: current.userState.selectedListId === list.id ? null : current.userState.selectedListId },
        }),
        save: (client) => client.rpc("delete_list_with_undo", { p_undo_id: undoId, p_list_id: list.id }),
      },
    });
    return list;
  }

  /** Renames, recolours, shows, hides, archives and restores lists. */
  function updateList(listId: string, patch: Partial<StickyList>, message: { title: string; body?: string; announce?: boolean }, selectedListId?: string | null) {
    const state = getWorkspace();
    const list = state.lists.find((item) => item.id === listId);
    const change = list ? difference(list, patch) : null;
    if (!list || !change) return;
    const before = state.userState.selectedListId;
    const selected = selectedListId === undefined ? before : selectedListId;
    const write = (values: Partial<StickyList>, selection: string | null) => (current: StickyWorkspaceData) => ({
      ...current,
      lists: patchRow(current.lists, listId, { ...values, updatedAt: nowIso() }),
      userState: { ...current.userState, selectedListId: selection },
    });
    const toRow = (values: Partial<StickyList>) => ({
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.color === undefined ? {} : { color: values.color }),
      ...(values.isVisibleOnBoard === undefined ? {} : { is_visible_on_board: values.isVisibleOnBoard }),
      ...(values.archivedAt === undefined ? {} : { archived_at: values.archivedAt }),
    });
    void commit({
      label: "List",
      update: write(change.next, selected),
      save: (client) => client.from("lists").update(toRow(change.next)).eq("id", listId),
      undo: {
        ...message,
        ...returnInPlace(state, [{ kind: "lists" }], {
          update: write(change.previous, before),
          save: (client) => client.from("lists").update(toRow(change.previous)).eq("id", listId),
        }),
      },
    });
  }

  function deleteList(list: StickyList) {
    const state = getWorkspace();
    const undoId = createId();
    const tasks = state.tasks.filter((task) => task.listId === list.id);
    const taskIds = new Set(tasks.map((task) => task.id));
    const subtasks = state.subtasks.filter((subtask) => taskIds.has(subtask.taskId));
    const routineIds = new Set(tasks.map((task) => task.routineId).filter(Boolean));
    const rules = state.recurrenceRules.filter((rule) => taskIds.has(rule.taskId) || routineIds.has(rule.id));
    const ruleIds = new Set(rules.map((rule) => rule.id));
    const paused = state.pausedRoutines.filter((routine) => routine.listId === list.id);
    const selectedBefore = state.userState.selectedListId;
    void commit({
      label: "List delete",
      update: (current) => ({
        ...current,
        lists: current.lists.filter((item) => item.id !== list.id),
        tasks: current.tasks.filter((task) => task.listId !== list.id),
        subtasks: current.subtasks.filter((subtask) => !taskIds.has(subtask.taskId)),
        recurrenceRules: current.recurrenceRules.filter((rule) => !ruleIds.has(rule.id)),
        pausedRoutines: current.pausedRoutines.filter((routine) => routine.listId !== list.id),
        userState: { ...current.userState, selectedListId: selectedBefore === list.id ? null : selectedBefore },
      }),
      save: (client) => client.rpc("delete_list_with_undo", { p_undo_id: undoId, p_list_id: list.id }),
      undo: {
        title: "List deleted",
        body: tasks.length ? `${list.name} and ${tasks.length} ${plural(tasks.length, "task")}` : list.name,
        announce: true,
        ...returnInPlace(state, [{ kind: "lists" }], {
          update: (current) => ({
            ...current,
            lists: withRows(current.lists, [list]),
            tasks: withRows(current.tasks, tasks),
            subtasks: withRows(current.subtasks, subtasks),
            recurrenceRules: withRows(current.recurrenceRules, rules),
            pausedRoutines: withRows(current.pausedRoutines, paused),
            userState: { ...current.userState, selectedListId: selectedBefore },
          }),
          save: (client) => client.rpc("restore_deleted", { p_undo_id: undoId }),
        }),
      },
    });
    onTasksRemoved(taskIds);
  }

  function saveListOrder(orderedIds: string[]) {
    const previousIds = activeLists(getWorkspace()).map((list) => list.id);
    if (previousIds.join() === orderedIds.join()) return;
    let restored: string[] = [];
    void commit({
      label: "List order",
      update: (state) => ({ ...state, lists: applyOrder(state.lists, orderedIds) }),
      save: (client) => client.rpc("reorder_lists", { p_list_ids: orderedIds }),
      undo: {
        title: "Lists reordered",
        update: (state) => {
          restored = orderLike(activeLists(state).map((list) => list.id), previousIds);
          return { ...state, lists: applyOrder(state.lists, restored) };
        },
        save: (client) => client.rpc("reorder_lists", { p_list_ids: restored }),
      },
    });
  }

  function moveList(listId: string, direction: -1 | 1) {
    const ids = activeLists(getWorkspace()).map((list) => list.id);
    const index = ids.indexOf(listId);
    if (index < 0 || index + direction < 0 || index + direction >= ids.length) return;
    saveListOrder(arrayMove(ids, index, index + direction));
  }

  return {
    createTask, updateTask, saveTaskOrder, placeTask, setCompleted, deleteTask, clearCompleted, duplicateTask,
    addSubtask, updateSubtask, saveSubtaskOrder, deleteSubtask,
    setRepeating, updateRepeat, setPaused,
    createList, updateList, deleteList, saveListOrder, moveList,
  };
}

export type WorkspaceActions = ReturnType<typeof createWorkspaceActions>;

/** "Just today", or the day itself when the task belongs to another date. */
export function occurrenceChoiceLabel(task: StickyTask) {
  const day = task.scheduledDate ?? task.dueDate;
  if (!day || day === occurrenceLocalDay(task.timezone)) return "Just today";
  return `Just ${format(new Date(`${day}T00:00:00`), "MMM d")}`;
}
