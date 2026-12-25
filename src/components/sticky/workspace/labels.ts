import { plural } from "@/lib/sticky/workspace-helpers";
import type { StickyColor, StickyTaskSortMode, StickyTaskViewFilter } from "@/types/sticky";

export const COLORS: StickyColor[] = [
  "coral",
  "ember",
  "sun",
  "lime",
  "mint",
  "teal",
  "sky",
  "azure",
  "violet",
  "magenta",
  "rose",
  "ink",
];

export function colorLabel(color: StickyColor) {
  const labels: Record<StickyColor, string> = {
    sun: "Sun",
    coral: "Coral",
    mint: "Mint",
    sky: "Sky",
    violet: "Violet",
    ink: "Ink",
    ember: "Ember",
    rose: "Rose",
    lime: "Lime",
    teal: "Teal",
    azure: "Azure",
    magenta: "Magenta",
  };
  return labels[color];
}

export const TASK_VIEW_LABELS: Record<StickyTaskViewFilter, string> = {
  all: "All",
  today: "Today",
  all_today: "All today",
  daily: "Daily",
  due: "Scheduled",
  undated: "Undated",
  overdue: "Overdue",
  recurring: "Repeating",
  subtasks: "Subtasks",
};

export const TASK_VIEW_ORDER: StickyTaskViewFilter[] = [
  "all",
  "all_today",
  "today",
  "daily",
  "due",
  "undated",
  "overdue",
  "recurring",
  "subtasks",
];

export const TASK_SORT_LABELS: Record<StickyTaskSortMode, string> = {
  custom: "Custom",
  due: "Due date",
  added: "Date added",
};

export const TASK_SORT_ACCESSIBLE_LABELS: Record<StickyTaskSortMode, string> = {
  custom: "Custom order",
  due: "Due date",
  added: "Date added",
};

export function taskViewButtonLabel(label: string, count: number, active: boolean) {
  return `${active ? "Current" : "Show"} task view: ${label}, ${count} ${plural(count, "task")}`;
}

export function taskSortButtonLabel(sortMode: StickyTaskSortMode, active: boolean) {
  const label = TASK_SORT_ACCESSIBLE_LABELS[sortMode];

  return active ? `Current task sort: ${label}` : `Sort tasks by ${label.toLowerCase()}`;
}
