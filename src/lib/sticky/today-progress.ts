import { occurrenceStatus } from "@sticky/domain";
import type { StickyTask } from "@/types/sticky";

/**
 * How much of today is done: everything due today, finished or not. A repeat
 * counts on the day it was scheduled for, and a skipped one was never owed.
 */
export function todayProgress(tasks: StickyTask[], todayKey: string) {
  let done = 0;
  let total = 0;
  for (const task of tasks) {
    const day = (task.routineId ? task.scheduledDate : null) ?? task.dueDate;
    if (day?.slice(0, 10) !== todayKey) continue;
    const status = occurrenceStatus(task);
    if (status === "skipped" || status === "not_scheduled") continue;
    total += 1;
    if (status === "completed") done += 1;
  }
  return { done, total, rate: total ? Math.round((done / total) * 100) : 0 };
}
