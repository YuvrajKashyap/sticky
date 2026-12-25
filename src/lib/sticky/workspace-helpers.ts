import { listToDb } from "@/lib/sticky/mappers";
import { captureTimeLabel } from "@/components/sticky/CaptureScheduler";
import { relativeDueDateLabel } from "@/lib/sticky/due-date-label";
import { matchingTaskItems } from "@/lib/sticky/task-filter";
import { type DueSchedule, compareDueSchedules, dueScheduleGroupKey } from "@/lib/sticky/task-order";
import type { RecurrenceFrequency, StickyColor, StickyLaunchIntent, StickyList, StickySubtask, StickyTask, StickyTaskViewFilter, StickyWorkspaceData } from "@/types/sticky";
import { format } from "date-fns";

export function createId() {
  return crypto.randomUUID();
}

export function nowIso() {
  return new Date().toISOString();
}

export function nextSortOrder(values: Array<{ sortOrder: number }>) {
  return values.length ? Math.max(...values.map((item) => item.sortOrder)) + 1000 : 1000;
}

export function nextCompletedSortOrder(values: Array<{ completedSortOrder: number | null }>) {
  const orders = values
    .map((item) => item.completedSortOrder)
    .filter((order): order is number => typeof order === "number");
  return orders.length ? Math.max(...orders) + 1000 : 1000;
}

export function bySortOrder<T extends { sortOrder: number; createdAt: string }>(a: T, b: T) {
  return a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt);
}

/** Date added order: the most recently captured item first, ties by saved order. */
export function byAddedDesc<T extends { sortOrder: number; createdAt: string }>(a: T, b: T) {
  return b.createdAt.localeCompare(a.createdAt) || bySortOrder(a, b);
}

export function plural(value: number, singular: string, pluralForm = `${singular}s`) {
  return value === 1 ? singular : pluralForm;
}

export function humanDue(task: StickyTask) {
  if (!task.dueDate) {
    return null;
  }

  const date = new Date(`${task.dueDate}T${task.dueTime ?? "00:00"}`);
  const dateLabel = relativeDueDateLabel(task.dueDate) ?? format(date, "MMM d");
  return `${dateLabel}${task.dueTime ? ` at ${captureTimeLabel(task.dueTime)}` : ""}`;
}

export function humanDate(date: string) {
  return format(new Date(`${date}T00:00:00`), "MMM d, yyyy");
}

export function localDateKey(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return format(date, "yyyy-MM-dd");
}

export function listSlug(value: string) {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function compactListSlug(value: string) {
  return listSlug(value).replace(/-/g, "");
}

export function visualVariant(value: string, count: number) {
  let hash = 0;

  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }

  return (Math.abs(hash) % count) + 1;
}

export function countTextMatches(text: string | null | undefined, query: string) {
  if (!text || !query) {
    return 0;
  }

  const normalizedText = text.toLowerCase();
  let count = 0;
  let index = normalizedText.indexOf(query);

  while (index !== -1) {
    count += 1;
    index = normalizedText.indexOf(query, index + query.length);
  }

  return count;
}

export function taskFindText(task: StickyTask, subtasks: StickySubtask[], dueLabel: string | null) {
  return [task.title, task.details, dueLabel, ...subtasks.map((subtask) => subtask.title)]
    .filter(Boolean)
    .join(" ");
}

export function taskMatchesView(task: StickyTask, subtasks: StickySubtask[], frequency: RecurrenceFrequency | null, filter: StickyTaskViewFilter, today: string) {
  return matchingTaskItems(task, subtasks, frequency, filter, today).length > 0;
}

export function taskDueScheduleForView(task: StickyTask, subtasks: StickySubtask[], filter: StickyTaskViewFilter, todayKey: string): DueSchedule {
  const candidates = matchingTaskItems(task, subtasks, null, filter, todayKey)
    .map(item => ({ dueDate: item.dueDate, dueTime: item.dueTime ?? null }));
  return candidates.sort(compareDueSchedules)[0] ?? task;
}

export function taskDueGroupKeyForView(
  task: StickyTask,
  subtasks: StickySubtask[],
  filter: StickyTaskViewFilter,
  todayKey: string,
) {
  return dueScheduleGroupKey(taskDueScheduleForView(task, subtasks, filter, todayKey));
}

export function tasksShareDueGroupForView(
  first: StickyTask,
  second: StickyTask,
  subtasksByTask: Map<string, StickySubtask[]>,
  filter: StickyTaskViewFilter,
  todayKey: string,
) {
  return (
    taskDueGroupKeyForView(first, subtasksByTask.get(first.id) ?? [], filter, todayKey) ===
    taskDueGroupKeyForView(second, subtasksByTask.get(second.id) ?? [], filter, todayKey)
  );
}

export function compareTasksForView(
  first: StickyTask,
  second: StickyTask,
  subtasksByTask: Map<string, StickySubtask[]>,
  filter: StickyTaskViewFilter,
  todayKey: string,
) {
  return (
    compareDueSchedules(
      taskDueScheduleForView(first, subtasksByTask.get(first.id) ?? [], filter, todayKey),
      taskDueScheduleForView(second, subtasksByTask.get(second.id) ?? [], filter, todayKey),
    ) || bySortOrder(first, second)
  );
}

export function subtaskDueGroupKey(subtask: StickySubtask) {
  return dueScheduleGroupKey({ dueDate: subtask.dueDate, dueTime: null });
}

export function compareSubtasksByDueSchedule(first: StickySubtask, second: StickySubtask) {
  return (
    compareDueSchedules(
      { dueDate: first.dueDate, dueTime: null },
      { dueDate: second.dueDate, dueTime: null },
    ) || bySortOrder(first, second)
  );
}

export function recurrenceFamilyKey(task: StickyTask) {
  return JSON.stringify([
    task.listId,
    task.title,
    task.details,
    task.color,
    task.dueTime,
    task.timezone,
  ]);
}

export const DEFAULT_PLATE_GROUP_ORDER = ["UTD", "Career", "Skills", "$$$", "OS"];

export const PLATE_VISIBLE_LIMITS: Record<string, number> = {
  UTD: 3,
  Career: 3,
  Skills: 4,
  "$$$": 0,
  OS: 3,
};

export type PlateTaskGroup = {
  name: string;
  color: StickyColor;
  tasks: StickyTask[];
};

export function getPlateTaskGroups(tasks: StickyTask[]): PlateTaskGroup[] {
  const groups = new Map<string, PlateTaskGroup>();

  for (const task of tasks) {
    const [rawGroup, ...rawTitleParts] = task.title.split("/");
    const groupName = rawTitleParts.length ? rawGroup.trim() : "Tasks";
    const displayTitle = rawTitleParts.length ? rawTitleParts.join("/").trim() : task.title;
    const normalizedGroup = groupName || "Tasks";
    const taskForDisplay = displayTitle && displayTitle !== task.title ? { ...task, title: displayTitle } : task;
    const existing = groups.get(normalizedGroup);

    if (existing) {
      existing.tasks.push(taskForDisplay);
      continue;
    }

    groups.set(normalizedGroup, {
      name: normalizedGroup,
      color: task.color,
      tasks: [taskForDisplay],
    });
  }

  return Array.from(groups.values()).sort((a, b) => {
    const orderA = DEFAULT_PLATE_GROUP_ORDER.indexOf(a.name);
    const orderB = DEFAULT_PLATE_GROUP_ORDER.indexOf(b.name);

    if (orderA !== -1 || orderB !== -1) {
      return (orderA === -1 ? Number.MAX_SAFE_INTEGER : orderA) - (orderB === -1 ? Number.MAX_SAFE_INTEGER : orderB);
    }

    return a.name.localeCompare(b.name);
  });
}

export function normalizeWorkspacePreferences(data: StickyWorkspaceData): StickyWorkspaceData {
  return {
    ...data,
    lists: data.lists.map((list) => ({
      ...list,
      isVisibleOnBoard: list.isVisibleOnBoard ?? true,
      archivedAt: list.archivedAt ?? null,
    })),
    preferences: {
      ...data.preferences,
      colorMode: data.preferences.colorMode === "dark" ? "dark" : "light",
      boardStyle: data.preferences.boardStyle ?? "pad",
      interfaceSizeMode: data.preferences.interfaceSizeMode ?? "auto",
      interfaceScale: data.preferences.interfaceScale ?? 100,
      interfaceAutoBias: data.preferences.interfaceAutoBias ?? 0,
    },
  };
}

export function normalizeWorkspaceForInitialLoad(
  data: StickyWorkspaceData,
  initialLaunchIntent?: StickyLaunchIntent,
): StickyWorkspaceData {
  const normalized = normalizeWorkspacePreferences(data);
  const savedCaptureListId = normalized.userState.selectedListId;
  const captureListId =
    savedCaptureListId &&
    normalized.lists.some(
      (list) => list.id === savedCaptureListId && !list.archivedAt,
    )
      ? savedCaptureListId
      : normalized.lists
          .filter((list) => !list.archivedAt)
          .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))[0]?.id ??
        null;

  return {
    ...normalized,
    userState: {
      ...normalized.userState,
      // Normal launches always open the aggregate All tasks board. The
      // dedicated capture shortcut is the one intentional exception because
      // its input needs a concrete destination list.
      selectedListId:
        initialLaunchIntent === "capture"
          ? captureListId
          : null,
    },
  };
}

export function listInsertPayload(list: StickyList) {
  return {
    id: list.id,
    user_id: list.userId,
    ...listToDb(list),
  };
}
