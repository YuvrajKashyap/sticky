import { expect, it } from "vitest";
import { occurrenceLocalDay } from "@sticky/domain";
import type { StickyTask } from "@/types/sticky";
import { todayProgress } from "./today-progress";

const today = occurrenceLocalDay("UTC");
const task = (patch: Partial<StickyTask>) => ({ isCompleted: false, dueDate: today, timezone: "UTC", ...patch }) as StickyTask;

it("counts only what is due today", () => {
  expect(todayProgress([
    task({ isCompleted: true }),
    task({}),
    task({ routineId: "r", scheduledDate: today, isCompleted: true }),
    task({ routineId: "r", scheduledDate: today, occurrenceStatus: "pending" }),
    task({ dueDate: "2020-01-01", isCompleted: true }),
    task({ dueDate: null }),
  ], today)).toEqual({ done: 2, total: 4, rate: 50 });
});

it("leaves out skipped repeats and missed earlier days", () => {
  expect(todayProgress([
    task({ routineId: "r", scheduledDate: today, occurrenceStatus: "skipped" }),
    task({ routineId: "r", scheduledDate: "2020-01-01", dueDate: "2020-01-01" }),
  ], today)).toEqual({ done: 0, total: 0, rate: 0 });
});
