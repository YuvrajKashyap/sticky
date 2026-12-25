import { describe, expect, it } from "vitest";
import { pokeApiPayload, pokeApiRequestInit, pokeNotificationInstruction } from "./notifications";
import { buildDailyAgendaMessage, selectDailyAgendaItems, type DailyAgendaItems } from "./daily-agenda";

const items: DailyAgendaItems = {
  dueTasks: [{
    id: "task-1",
    listId: "list-1",
    listName: "Software",
    title: "Ship Sticky",
    dueTime: "09:30:00",
    dueDate: "2026-07-19",
    sortOrder: 1000,
  }],
  dueSubtasks: [{
    id: "subtask-1",
    listId: "list-1",
    listName: "Software",
    parentTaskId: "task-2",
    parentTitle: "Projects",
    title: "Racial detection",
    dueDate: "2026-07-19",
    sortOrder: 1000,
  }],
  upcomingItems: [{
    kind: "subtask",
    id: "subtask-2",
    listId: "list-2",
    listName: "Immigration",
    title: "Collect evidence",
    parentTitle: "Prepare O-1",
    dueDate: "2026-07-20",
    dueTime: null,
    sortOrder: 1000,
  }, {
    kind: "task",
    id: "task-4",
    listId: "list-1",
    listName: "Software",
    title: "Release agenda",
    parentTitle: null,
    dueDate: "2026-07-22",
    dueTime: "14:00:00",
    sortOrder: 2000,
  }],
  overdueTasks: [{
    id: "task-6",
    listId: "list-1",
    listName: "Software",
    title: "Renew domain",
    dueTime: null,
    dueDate: "2026-07-17",
    sortOrder: 1000,
  }],
  overdueSubtasks: [{
    id: "subtask-4",
    listId: "list-2",
    listName: "Immigration",
    parentTaskId: "task-5",
    parentTitle: "Prepare O-1",
    title: "Scan passport",
    dueDate: "2026-07-16",
    sortOrder: 1000,
  }],
  undatedTasks: [{
    id: "task-3",
    listId: "list-2",
    listName: "Immigration",
    title: "Find O-1 requirements",
    dueTime: null,
    dueDate: null,
    sortOrder: 1000,
  }],
  undatedSubtasks: [{
    id: "subtask-3",
    listId: "list-2",
    listName: "Immigration",
    parentTaskId: "task-5",
    parentTitle: "Prepare O-1",
    title: "Request recommendation letters",
    dueDate: null,
    sortOrder: 2000,
  }],
};

describe("daily Poke agenda", () => {
  it("never repeats items due today in the next three upcoming section", () => {
    const selected = selectDailyAgendaItems(
      "2026-07-20",
      [{ id: "list-pa", name: "PA", sort_order: 1000 }],
      [
        { id: "today", list_id: "list-pa", title: "Weekly staff meeting", due_date: "2026-07-20", due_time: "16:30:00", sort_order: 1000 },
        { id: "tomorrow", list_id: "list-pa", title: "Prepare agenda", due_date: "2026-07-21", due_time: null, sort_order: 2000 },
        { id: "sunday", list_id: "list-pa", title: "Submit PA weekly report", due_date: "2026-07-26", due_time: "23:59:00", sort_order: 3000 },
      ],
      [],
    );

    expect(selected.dueTasks.map((task) => task.id)).toEqual(["today"]);
    expect(selected.upcomingItems.map((task) => task.id)).toEqual(["tomorrow", "sunday"]);
    expect(selected.upcomingItems.some((task) => task.id === "today")).toBe(false);
  });

  it("places every active subtask in the matching daily-agenda section", () => {
    const selected = selectDailyAgendaItems(
      "2026-07-20",
      [{ id: "list-immigration", name: "Immigration", sort_order: 1000 }],
      [{ id: "parent", list_id: "list-immigration", title: "Prepare O-1", due_date: null, due_time: null, sort_order: 1000 }],
      [
        { id: "undated-step", task_id: "parent", title: "Request letters", due_date: null, sort_order: 1000 },
        { id: "today-step", task_id: "parent", title: "Collect passport", due_date: "2026-07-20", sort_order: 2000 },
        { id: "future-step", task_id: "parent", title: "File petition", due_date: "2026-07-22", sort_order: 3000 },
      ],
    );

    expect(selected.undatedSubtasks.map((subtask) => subtask.id)).toEqual(["undated-step"]);
    expect(selected.dueSubtasks.map((subtask) => subtask.id)).toEqual(["today-step"]);
    expect(selected.upcomingItems.map((item) => item.id)).toContain("future-step");
  });

  it("lists overdue work but never a routine's missed or paused days", () => {
    const row = { list_id: "list-pa", due_time: null, sort_order: 1000 };
    const selected = selectDailyAgendaItems(
      "2026-07-20",
      [{ id: "list-pa", name: "PA", sort_order: 1000 }],
      [
        { ...row, id: "late", title: "Late", due_date: "2026-07-18", routine_id: null, occurrence_status: null },
        { ...row, id: "missed", title: "Water plants", due_date: "2026-07-19", routine_id: "r", occurrence_status: "missed" },
        { ...row, id: "today", title: "Water plants", due_date: "2026-07-20", routine_id: "r", occurrence_status: "pending" },
        { ...row, id: "paused", title: "Stretch", due_date: "2026-07-20", routine_id: "s", occurrence_status: "not_scheduled" },
      ],
      [],
    );
    expect(selected.overdueTasks.map((task) => task.id)).toEqual(["late"]);
    expect(selected.dueTasks.map((task) => task.id)).toEqual(["today"]);
  });

  it("renders today's items, every active undated item, and then the next three dated items", () => {
    const message = buildDailyAgendaMessage("2026-07-19", "America/Chicago", items, {
      siteUrl: "https://sticky.example.com",
    });

    expect(message).toContain("TODAY'S TASKS (2)");
    expect(message).toContain("Software - Ship Sticky at 9:30 AM");
    expect(message).toContain("Software - Projects\n  ↳ Racial detection");
    expect(message).toContain("OVERDUE (2)\n• Thu, Jul 16 · Immigration - Prepare O-1\n  ↳ Scan passport\n• Fri, Jul 17 · Software - Renew domain");
    expect(message.indexOf("TODAY'S TASKS")).toBeLessThan(message.indexOf("OVERDUE"));
    expect(message.indexOf("OVERDUE")).toBeLessThan(message.indexOf("ACTIVE WITHOUT A DUE DATE"));
    expect(message).toContain("TOP 3 UPCOMING (2)");
    expect(message).toContain("Mon, Jul 20 · Immigration - Prepare O-1\n  ↳ Collect evidence");
    expect(message).toContain("Wed, Jul 22 · Software - Release agenda at 2:00 PM");
    expect(message).toContain("ACTIVE WITHOUT A DUE DATE (2)\nImmigration\n• Find O-1 requirements\n• Prepare O-1\n  ↳ Request recommendation letters");
    expect(message).toContain("https://sticky.example.com/?view=today");
    expect(message.indexOf("TODAY'S TASKS")).toBeLessThan(message.indexOf("ACTIVE WITHOUT A DUE DATE"));
    expect(message.indexOf("ACTIVE WITHOUT A DUE DATE")).toBeLessThan(message.indexOf("TOP 3 UPCOMING"));
  });

  it("still sends a useful agenda when both sections are empty", () => {
    const message = buildDailyAgendaMessage("2026-07-19", "America/Chicago", {
      dueTasks: [],
      dueSubtasks: [],
      overdueTasks: [],
      overdueSubtasks: [],
      upcomingItems: [],
      undatedTasks: [],
      undatedSubtasks: [],
    }, { test: true });

    expect(message).toContain("TEST - Sticky daily agenda");
    expect(message).toContain("Nothing is due today.");
    expect(message).toContain("Nothing is overdue.");
    expect(message).toContain("No upcoming dated tasks.");
    expect(message).toContain("No active undated tasks.");
  });

  it("gives Poke an explicit outbound-notification instruction", () => {
    const instruction = pokeNotificationInstruction("TEST - Sticky daily agenda");

    expect(instruction).toContain("Reply in my current Poke conversation now");
    expect(instruction).toContain("Do not use any tools, modify anything");
    expect(instruction).toContain("TEST - Sticky daily agenda");
  });

  it("sends Poke only the documented message payload", () => {
    expect(pokeApiPayload("test")).toEqual({ message: "test" });
    expect(pokeApiRequestInit("poke-key", "test")).toEqual({
      method: "POST",
      headers: {
        Authorization: "Bearer poke-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: "test" }),
    });
  });
});
