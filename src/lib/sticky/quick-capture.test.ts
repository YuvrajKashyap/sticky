import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseQuickCaptureIntent } from "./quick-capture";

const lists = [{ id: "home", name: "Home & Garden" }];
const parse = (text: string) => {
  const { title, dueDate, dueTime } = parseQuickCaptureIntent(text, lists);
  return [title, dueDate, dueTime];
};

describe("quick capture", () => {
  // Wednesday 11 March 2026, local time.
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 2, 11, 10, 0)); });
  afterEach(() => vi.useRealTimers());

  const today = "2026-03-11";
  const tomorrow = "2026-03-12";

  it.each([
    ["Buy 2 tickets at 3pm", ["Buy 2 tickets", today, "15:00"]],
    ["Read 10 pages tomorrow 5pm", ["Read 10 pages", tomorrow, "17:00"]],
    ["Gym tomorrow morning at 8am", ["Gym", tomorrow, "08:00"]],
    ["Review today's notes", ["Review today's notes", null, null]],
    ["Review today’s notes tomorrow", ["Review today’s notes", tomorrow, null]],
    ["Send Monday's report", ["Send Monday's report", null, null]],
    ["Buy 12 eggs", ["Buy 12 eggs", null, null]],
    ["Call mom at 5", ["Call mom at 5", null, null]],
    ["Standup 9:30", ["Standup", today, "09:30"]],
    ["Dinner at 7:15 pm friday", ["Dinner", "2026-03-13", "19:15"]],
    ["Lunch 12pm", ["Lunch", today, "12:00"]],
    ["Backup 12am tomorrow", ["Backup", tomorrow, "00:00"]],
    ["Water plants in the morning", ["Water plants", today, "09:00"]],
    ["Send good morning email", ["Send good morning email", null, null]],
    ["Movie tonight", ["Movie", today, "18:00"]],
    ["Movie tonight at 9pm", ["Movie", today, "21:00"]],
    ["Plan trip next week", ["Plan trip", "2026-03-18", null]],
    ["Ship v2.10 at 4pm", ["Ship v2.10", today, "16:00"]],
    ["Pay $5pm fee", ["Pay $5pm fee", null, null]],
    ["Watch 17pm clip", ["Watch 17pm clip", null, null]],
    ["today", ["today", today, null]],
  ])("%s", (text, expected) => expect(parse(text)).toEqual(expected));

  it("sends the task to the list named with a hash", () => {
    const intent = parseQuickCaptureIntent("Mow lawn #home-and-garden saturday", lists);
    expect(intent).toMatchObject({ title: "Mow lawn", listId: "home", dueDate: "2026-03-14" });
  });
});
