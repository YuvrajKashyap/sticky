import type { WorkspaceRecords } from "@sticky/data";
import type {
  DbList,
  DbPausedRoutine,
  DbRecurrenceRule,
  DbSubtask,
  DbTask,
  DbUser,
  DbUserPreferences,
  DbUserState,
  StickyList,
  StickyPausedRoutine,
  StickyPreferences,
  StickyRecurrenceRule,
  StickySubtask,
  StickyTask,
  StickyUser,
  StickyUserState,
  StickyWorkspaceData,
} from "@/types/sticky";

export function mapWorkspaceRecords(records: WorkspaceRecords): Omit<StickyWorkspaceData, "user"> {
  return {
    lists: records.lists.map((row) => mapList(row as DbList)),
    tasks: records.tasks.map((row) => mapTask(row as DbTask)),
    subtasks: records.subtasks.map((row) => mapSubtask(row as DbSubtask)),
    recurrenceRules: records.recurrenceRules.map((row) => mapRecurrenceRule(row as DbRecurrenceRule)),
    pausedRoutines: records.pausedRoutines.map((row) => mapPausedRoutine(row as DbPausedRoutine)),
    preferences: mapPreferences(records.preferences as DbUserPreferences | null),
    userState: mapUserState(records.userState as DbUserState | null),
    history: records.history,
  };
}

export function mapUser(row: DbUser): StickyUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  };
}

export function mapList(row: DbList): StickyList {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    color: row.color,
    sortOrder: row.sort_order,
    isVisibleOnBoard: row.is_visible_on_board ?? true,
    archivedAt: row.archived_at ?? null,
    version: row.version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapTask(row: DbTask): StickyTask {
  return {
    routineId: row.routine_id ?? null,
    scheduledDate: row.scheduled_date ?? null,
    occurrenceStatus: row.occurrence_status ?? null,

    id: row.id,
    userId: row.user_id,
    listId: row.list_id,
    title: row.title,
    details: row.details,
    color: row.color,
    dueDate: row.due_date,
    dueTime: row.due_time,
    timezone: row.timezone,
    isCompleted: row.is_completed,
    completedAt: row.completed_at,
    sortOrder: row.sort_order,
    completedSortOrder: row.completed_sort_order,
    version: row.version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSubtask(row: DbSubtask): StickySubtask {
  return {
    id: row.id,
    userId: row.user_id,
    taskId: row.task_id,
    title: row.title,
    dueDate: row.due_date,
    isCompleted: row.is_completed,
    completedAt: row.completed_at,
    sortOrder: row.sort_order,
    version: row.version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRecurrenceRule(row: DbRecurrenceRule): StickyRecurrenceRule {
  return {
    id: row.id,
    userId: row.user_id,
    taskId: row.task_id,
    frequency: row.frequency,
    intervalCount: row.interval_count,
    daysOfWeek: row.days_of_week ?? [],
    monthDay: row.month_day,
    monthDays: row.month_days ?? [],
    startsOn: row.starts_on,
    endType: row.end_type,
    endDate: row.end_date,
    occurrenceCount: row.occurrence_count,
    timezone: row.timezone,
    paused: row.paused,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapPausedRoutine(row: DbPausedRoutine): StickyPausedRoutine {
  return {
    id: row.id,
    listId: row.list_id,
    title: row.title,
    color: row.color,
    frequency: row.frequency,
    updatedAt: row.updated_at,
  };
}

export function mapPreferences(row: DbUserPreferences | null): StickyPreferences {
  return {
    completedOpenByList: row?.completed_open_by_list ?? {},
    density: row?.density ?? "comfortable",
    colorMode: row?.color_mode === "dark" ? "dark" : "light",
    boardStyle: row?.board_style ?? "pad",
    taskViewFilter: row?.task_view_filter ?? "all",
    taskSortMode: row?.task_sort_mode ?? "custom",
    interfaceSizeMode: row?.interface_size_mode ?? "auto",
    interfaceScale: row?.interface_scale ?? 100,
    interfaceAutoBias: row?.interface_auto_bias ?? 0,
  };
}

export function mapUserState(row: DbUserState | null): StickyUserState {
  return {
    selectedListId: row?.selected_list_id ?? null,
    searchQuery: row?.search_query ?? "",
  };
}

export function listToDb(list: Partial<StickyList>) {
  return {
    name: list.name,
    color: list.color,
    sort_order: list.sortOrder,
    is_visible_on_board: list.isVisibleOnBoard,
    archived_at: list.archivedAt,
  };
}

export function taskToDb(task: Partial<StickyTask>) {
  return {
    list_id: task.listId,
    title: task.title,
    details: task.details,
    color: task.color,
    due_date: task.dueDate,
    due_time: task.dueTime,
    timezone: task.timezone,
    is_completed: task.isCompleted,
    completed_at: task.completedAt,
    sort_order: task.sortOrder,
    completed_sort_order: task.completedSortOrder,
  };
}

export function subtaskToDb(subtask: Partial<StickySubtask>) {
  return {
    task_id: subtask.taskId,
    title: subtask.title,
    due_date: subtask.dueDate,
    is_completed: subtask.isCompleted,
    completed_at: subtask.completedAt,
    sort_order: subtask.sortOrder,
  };
}

export function recurrenceToDb(rule: Partial<StickyRecurrenceRule>) {
  return {
    task_id: rule.taskId,
    frequency: rule.frequency,
    interval_count: rule.intervalCount,
    days_of_week: rule.daysOfWeek,
    month_day: rule.monthDay,
    month_days: rule.monthDays,
    starts_on: rule.startsOn,
    end_type: rule.endType,
    end_date: rule.endDate,
    occurrence_count: rule.occurrenceCount,
    timezone: rule.timezone,
    paused: rule.paused,
  };
}
