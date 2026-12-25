import type { CaptureRepeat } from "@/components/sticky/CaptureScheduler";
import type { StickyColor, StickyList, StickyPausedRoutine, StickyTask } from "@/types/sticky";

export type ConfirmRequest = {
  title: string;
  body: string;
  actionLabel: string;
  tone?: "danger" | "default";
  onConfirm: () => void;
  /** A second way to go ahead, listed after the main one. */
  alternative?: { label: string; onConfirm: () => void };
};

export type SaveState = {
  pending: number;
  lastSavedAt: string | null;
  error: string | null;
};

export type WorkspacePulseTask = {
  id: string;
  title: string;
  listName: string;
  dueLabel: string | null;
  color: StickyColor;
  openSubtasks: number;
  isRecurring: boolean;
  isOverdue: boolean;
};

export type WorkspacePulse = {
  activeCount: number;
  completedCount: number;
  dueTodayCount: number;
  overdueCount: number;
  recurringCount: number;
  openSubtasksCount: number;
  completionRate: number;
  focusTasks: WorkspacePulseTask[];
  busiestListName: string | null;
  busiestListActiveCount: number;
};

export type CommandItem = {
  id: string;
  kind: "action" | "list" | "task" | "preference";
  title: string;
  detail: string;
  keywords: string;
  color?: StickyColor;
  run: () => void;
};

export type SearchResultItem = {
  key: string;
  kind: "list" | "task";
  listId: string;
  taskId: string | null;
  title: string;
  detail: string;
  color: StickyColor;
  isCompleted: boolean;
};

export type BoardColumn = {
  list: StickyList;
  activeTasks: StickyTask[];
  visibleTasks: StickyTask[];
  completedTasks: StickyTask[];
  completedCount: number;
  completedOpen: boolean;
  pausedRoutines: StickyPausedRoutine[];
};

export type QuickCaptureDraft = {
  details: string;
  dueDate: string;
  dueTime: string;
  repeat: CaptureRepeat | null;
};
