import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { readWorkspaceRecords } from "./workspace-read";

const userId = "owner";
const lists = [{ id: "one", user_id: userId }, { id: "two", user_id: userId }];
const tasks = [
  { id: "active", list_id: "one", user_id: userId, is_completed: false },
  { id: "done", list_id: "one", user_id: userId, is_completed: true },
  { id: "other-done", list_id: "two", user_id: userId, is_completed: true },
];

function database(completeDuringRead = false, withChildren = false, pausedRule = false) {
  const taskRows = tasks.map((task) => ({ ...task }));
  return createClient("http://localhost:54321", "test-key", {
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      const table = url.pathname.split("/").at(-1);
      if (table === "reconcile_my_routines") return Response.json(0);
      expect(url.searchParams.get("user_id")).toBe("eq.owner");
      let rows: object[] = [];
      if (table === "lists") rows = lists;
      if (table === "tasks") {
        if (completeDuringRead && url.searchParams.get("is_completed") === "eq.true") taskRows[0].is_completed = true;
        rows = taskRows.filter((task) => {
          const completed = url.searchParams.get("is_completed");
          const list = url.searchParams.get("list_id");
          const ids = url.searchParams.get("id")?.slice(4, -1).split(",");
          return (!ids || ids.includes(task.id)) && (!completed || task.is_completed === (completed === "eq.true")) && (!list || list === `eq.${task.list_id}`);
        });
      }
      if (table === "subtasks" && withChildren) {
        const children = [
          { id: "open-child", task_id: "done", user_id: userId, is_completed: false },
          { id: "done-child", task_id: "other-done", user_id: userId, is_completed: true },
        ];
        const ids = url.searchParams.get("task_id")?.slice(4, -1).split(",");
        const completed = url.searchParams.get("is_completed");
        rows = children.filter(child => (!ids || ids.includes(child.task_id)) && (!completed || child.is_completed === (completed === "eq.true")));
      }
      if (table === "task_recurrence_rules" && pausedRule) rows = [
        { id: "paused", frequency: "daily", paused: true, updated_at: "2026-12-01T00:00:00Z" },
        { id: "running", frequency: "weekly", paused: false, updated_at: "2026-12-01T00:00:00Z" },
      ];
      if (table === "routine_templates") {
        expect(url.searchParams.get("retired")).toBe("eq.false");
        rows = ["paused", "running"].map((id) => ({ id, list_id: "one", template: { title: `Routine ${id}`, color: "sun" } }));
      }
      if (table === "user_preferences") return Response.json({ completed_open_by_list: {} });
      if (table === "user_state") return Response.json({ selected_list_id: "one", search_query: "" });
      if (init?.method === "HEAD") return new Response(null, { headers: { "content-range": `0-0/${rows.length}` } });
      const from = Number(url.searchParams.get("offset") ?? 0);
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 2), 2);
      return Response.json(rows.slice(from, from + limit));
    } },
    db: { schema: "sticky" },
  });
}

describe("workspace loading", () => {
  it("lists paused routines by name and list, and always returns the array", async () => {
    expect((await readWorkspaceRecords(database(), userId)).pausedRoutines).toEqual([]);
    expect((await readWorkspaceRecords(database(false, false, true), userId)).pausedRoutines).toEqual([
      { id: "paused", list_id: "one", title: "Routine paused", color: "sun", frequency: "daily", updated_at: "2026-12-01T00:00:00Z" },
    ]);
  });
  it("does not duplicate a task completed between the active and history reads", async () => {
    const records = await readWorkspaceRecords(database(true), userId, ["one"]);
    expect(records.tasks.map((task) => task.id)).toEqual(["active", "done"]);
    expect(records.tasks.find((task) => task.id === "active")?.is_completed).toBe(true);
  });
  it("initially returns active tasks plus exact completed counts without loading closed piles", async () => {
    const records = await readWorkspaceRecords(database(), userId);
    expect(records.tasks.map((task) => task.id)).toEqual(["active"]);
    expect(records.history.completedCounts).toEqual({ one: 1, two: 1 });
    expect(records.history.loadedListIds).toEqual([]);
  });

  it("loads only the requested completed pile and includes state needed after reconnect", async () => {
    const records = await readWorkspaceRecords(database(), userId, ["one"]);
    expect(records.tasks.map((task) => task.id)).toEqual(["active", "done"]);
    expect(records.history.loadedListIds).toEqual(["one"]);
    expect(records.userState).toMatchObject({ selected_list_id: "one" });
    expect(records.preferences).toMatchObject({ completed_open_by_list: {} });
    expect(records.subtasks).toEqual([]);
    expect(records.recurrenceRules).toEqual([]);
  });
});

it("loads unfinished children of completed parents without opening the completed pile", async () => {
  const records = await readWorkspaceRecords(database(false, true), userId);
  expect(records.tasks.map(task => task.id)).toEqual(["active", "done"]);
  expect(records.subtasks.map(child => child.id)).toEqual(["open-child"]);
  expect(records.history.loadedCounts).toEqual({ one: 1, two: 0 });
  expect(records.history.completedCounts).toEqual({ one: 1, two: 1 });
  expect(records.history.loadedListIds).toEqual([]);
});
