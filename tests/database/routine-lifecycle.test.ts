import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { occurrenceLocalDay } from "@sticky/domain";
import { createTestOwner, testEnvironment } from "./fixtures";

const zone = "America/Chicago";
const { admin } = testEnvironment();
type Row = Record<string, unknown> & { id: string; scheduled_date: string; due_date: string; occurrence_status: string };

function day(offset: number) {
  const value = new Date(`${occurrenceLocalDay(zone)}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}
const noon = (offset: number) => `${day(offset)}T18:00:00Z`;
async function ok<T>(query: PromiseLike<{ data: T; error: { message: string } | null }>) {
  const result = await query;
  expect(result.error).toBeNull();
  return result.data as NonNullable<T>;
}

describe("repeating task lifecycle", () => {
  let owner: Awaited<ReturnType<typeof createTestOwner>>;
  let other: Awaited<ReturnType<typeof createTestOwner>>;
  beforeAll(async () => { owner = await createTestOwner(); other = await createTestOwner(); });
  afterAll(async () => { await owner?.cleanup(); await other?.cleanup(); });

  const run = (name: string, args: Record<string, unknown>, userId = owner.userId) => admin.rpc(name, { ...args, p_request_user_id: userId });
  async function makeList(name = "Lifecycle") {
    const id = randomUUID();
    await ok(admin.from("lists").insert({ id, user_id: owner.userId, name, sort_order: 5000 }));
    return id;
  }
  async function routine(startOffset = 0, schedule: Record<string, unknown> = {}, listId = owner.listId) {
    const id = randomUUID(), taskId = randomUUID();
    await ok(admin.from("tasks").insert({ id: taskId, user_id: owner.userId, list_id: listId, title: "Practice", details: "Scales", due_date: day(startOffset), due_time: "18:30", timezone: zone }));
    await ok(admin.from("task_recurrence_rules").insert({ id, user_id: owner.userId, task_id: taskId, frequency: "daily", starts_on: day(startOffset), timezone: zone, ...schedule }));
    if (startOffset < 0) {
      await ok(admin.from("routine_templates").update({ tracking_since: day(startOffset), scan_from: day(startOffset) }).eq("id", id));
      await reconcile(id, 0);
    }
    return { id, taskId };
  }
  const reconcile = (id: string, offset: number) => ok(run("reconcile_routine_occurrences", { p_routine_id: id, p_now: noon(offset) }));
  const rows = (id: string) => ok(admin.from("tasks").select("*").eq("routine_id", id).order("scheduled_date")) as Promise<Row[]>;
  const visible = async (id: string) => (await rows(id)).filter((row) => row.occurrence_status === "pending").map((row) => row.scheduled_date);
  const rule = async (id: string) => (await ok(admin.from("task_recurrence_rules").select("*").eq("id", id)) as Row[])[0];
  const template = async (id: string) => (await ok(admin.from("routine_templates").select("*").eq("id", id)) as Row[])[0];
  const stable = (items: Row[]) => items.map((item) => Object.fromEntries(Object.entries(item).filter(([key]) => !["updated_at", "version"].includes(key))));

  describe("deleting", () => {
    it("removes just today, keeps the routine, and never brings that day back", async () => {
      const { id } = await routine(-2);
      const before = await rows(id);
      const today = before.find((row) => row.scheduled_date === day(0))!;
      const undo = randomUUID();
      const first = await ok(run("delete_task_with_undo", { p_undo_id: undo, p_task_id: today.id, p_scope: "occurrence" }));
      expect(first).toMatchObject({ kind: "occurrence", restored: false, taskIds: [today.id] });
      // A retry with the same id repeats the answer, not the delete.
      expect(await ok(run("delete_task_with_undo", { p_undo_id: undo, p_task_id: today.id, p_scope: "occurrence" }))).toEqual(first);
      await reconcile(id, 0);
      expect((await rows(id)).map((row) => row.scheduled_date)).toEqual([day(-2), day(-1)]);
      await reconcile(id, 1);
      expect(await visible(id)).toEqual([day(1)]);
      expect((await rule(id)).task_id).not.toBe(today.id);

      await ok(run("restore_deleted", { p_undo_id: undo }));
      const restored = (await rows(id)).find((row) => row.scheduled_date === day(0))!;
      expect(stable([restored])).toEqual(stable([today]));
      const settled = await rows(id);
      expect(await ok(run("restore_deleted", { p_undo_id: undo }))).toMatchObject({ restored: true });
      expect(await rows(id)).toEqual(settled);
    });

    it("keeps a day deleted through any other path deleted", async () => {
      const { id, taskId } = await routine();
      await ok(admin.from("tasks").delete().eq("id", taskId));
      await reconcile(id, 0);
      expect(await rows(id)).toEqual([]);
      await reconcile(id, 1);
      expect(await visible(id)).toEqual([day(1)]);
    });

    it("stops repeating for good, keeps history, and undo restores the whole routine", async () => {
      const { id } = await routine(-3);
      const [done] = await rows(id);
      await ok(run("set_task_completed", { p_task_id: done.id, p_completed: true }));
      const before = await rows(id), ruleBefore = await rule(id), templateBefore = await template(id);
      const today = before.at(-1)!;
      await ok(run("replace_task_reminder", { p_task_id: today.id, p_kind: "relative", p_remind_at: noon(1), p_relative_minutes: 10, p_channels: ["poke"] }));
      const undo = randomUUID();
      await ok(run("delete_task_with_undo", { p_undo_id: undo, p_task_id: today.id, p_scope: "routine" }));
      await reconcile(id, 4);
      expect((await rows(id)).map((row) => row.occurrence_status)).toEqual(["completed", "not_completed", "not_completed"]);
      expect(await rule(id)).toBeUndefined();
      expect((await template(id)).retired).toBe(true);

      await ok(run("restore_deleted", { p_undo_id: undo }));
      expect(stable(await rows(id))).toEqual(stable(before));
      expect(stable([await rule(id)])).toEqual(stable([ruleBefore]));
      expect(stable([await template(id)])).toEqual(stable([templateBefore]));
      expect(await ok(admin.from("task_reminders").select("status,relative_minutes").eq("task_id", today.id))).toEqual([{ status: "scheduled", relative_minutes: 10 }]);
      await ok(run("restore_deleted", { p_undo_id: undo }));
      expect(stable(await rows(id))).toEqual(stable(before));
      await reconcile(id, 1);
      expect(await visible(id)).toEqual([day(1)]);
    });

    it("restores an ordinary task with its subtasks, and refuses another owner", async () => {
      const taskId = randomUUID(), undo = randomUUID();
      await ok(admin.from("tasks").insert({ id: taskId, user_id: owner.userId, list_id: owner.listId, title: "Plain" }));
      await ok(admin.from("subtasks").insert([1, 2].map((n) => ({ user_id: owner.userId, task_id: taskId, title: `Step ${n}`, sort_order: n * 1000, is_completed: n === 1, completed_at: n === 1 ? noon(0) : null }))));
      const before = await ok(admin.from("subtasks").select("*").eq("task_id", taskId).order("sort_order"));
      expect((await run("delete_task_with_undo", { p_undo_id: randomUUID(), p_task_id: taskId, p_scope: "task" }, other.userId)).error?.code).toBe("P0002");
      expect((await run("delete_task_with_undo", { p_undo_id: randomUUID(), p_task_id: taskId, p_scope: "everything" })).error?.code).toBe("22023");
      await ok(run("delete_task_with_undo", { p_undo_id: undo, p_task_id: taskId, p_scope: "task" }));
      expect((await run("restore_deleted", { p_undo_id: undo }, other.userId)).error?.code).toBe("P0002");
      expect((await owner.client.from("deleted_snapshots").select("id")).error).not.toBeNull();
      expect((await owner.client.rpc("restore_deleted", { p_undo_id: undo })).error).not.toBeNull();
      await ok(run("restore_deleted", { p_undo_id: undo }));
      const after = await ok(admin.from("subtasks").select("*").eq("task_id", taskId).order("sort_order"));
      expect(stable(after as Row[])).toEqual(stable(before as Row[]));
    });

    it("clears and restores a completed pile including a routine's finished day", async () => {
      const listId = await makeList();
      const { id } = await routine(-1, {}, listId);
      for (const row of await rows(id)) await ok(run("set_task_completed", { p_task_id: row.id, p_completed: true }));
      const before = await rows(id), undo = randomUUID();
      await ok(run("clear_completed_with_undo", { p_undo_id: undo, p_list_id: listId }));
      expect(await rows(id)).toEqual([]);
      await reconcile(id, 0);
      expect(await rows(id)).toEqual([]);
      await ok(run("restore_deleted", { p_undo_id: undo }));
      expect(stable(await rows(id))).toEqual(stable(before));
    });
  });

  describe("turning Repeat off", () => {
    it("keeps the current task as an ordinary one and undo relinks it", async () => {
      const { id } = await routine(-1);
      const saved = await rule(id);
      const today = (await rows(id)).at(-1)!;
      await ok(admin.from("task_recurrence_rules").delete().eq("id", id));
      const [kept] = await ok(admin.from("tasks").select("*").eq("id", today.id)) as Row[];
      expect(kept).toMatchObject({ due_date: day(0), due_time: "18:30:00", is_completed: false, routine_id: null, scheduled_date: null, occurrence_status: null });
      await reconcile(id, 3);
      expect((await rows(id)).map((row) => row.scheduled_date)).toEqual([day(-1)]);

      await ok(admin.from("task_recurrence_rules").insert(saved));
      expect((await rows(id)).map((row) => [row.id, row.scheduled_date, row.occurrence_status]).at(-1)).toEqual([today.id, day(0), "pending"]);
      await reconcile(id, 1);
      expect(await visible(id)).toEqual([day(1)]);
    });

    it("keeps a future task, and lets a kept task repeat again under a new rule", async () => {
      const { id, taskId } = await routine(5);
      await ok(admin.from("task_recurrence_rules").delete().eq("id", id));
      expect((await ok(admin.from("tasks").select("due_date,routine_id").eq("id", taskId)))[0]).toEqual({ due_date: day(5), routine_id: null });
      const next = randomUUID();
      await ok(admin.from("task_recurrence_rules").insert({ id: next, user_id: owner.userId, task_id: taskId, frequency: "daily", starts_on: day(2), timezone: zone }));
      expect(await visible(next)).toEqual([day(5)]);
    });

    it("keeps a paused routine's hidden task visible as a one-off", async () => {
      const { id, taskId } = await routine(0, { paused: true });
      await ok(admin.from("task_recurrence_rules").delete().eq("id", id));
      expect((await ok(admin.from("tasks").select("routine_id,occurrence_status").eq("id", taskId)))[0]).toEqual({ routine_id: null, occurrence_status: null });
    });
  });

  describe("changing a schedule", () => {
    it("moves a future task to its next date under the same id", async () => {
      const { id, taskId } = await routine(10);
      await ok(admin.from("task_recurrence_rules").update({ starts_on: day(20) }).eq("id", id));
      expect((await rows(id)).map((row) => [row.id, row.due_date, row.occurrence_status])).toEqual([[taskId, day(20), "pending"]]);
      const weekday = new Date(`${day(23)}T12:00:00Z`).getUTCDay();
      await ok(admin.from("task_recurrence_rules").update({ frequency: "weekly", days_of_week: [weekday] }).eq("id", id));
      expect(await visible(id)).toEqual([day(23)]);
    });

    it("creates the earlier days when the start moves earlier", async () => {
      const { id } = await routine(10);
      await ok(admin.from("task_recurrence_rules").update({ starts_on: day(0) }).eq("id", id));
      expect(await visible(id)).toEqual([day(0)]);
      await reconcile(id, 2);
      expect((await rows(id)).map((row) => row.scheduled_date)).toEqual([day(0), day(1), day(2)]);
      const later = await routine(10);
      await ok(admin.from("task_recurrence_rules").update({ starts_on: day(3) }).eq("id", later.id));
      expect(await visible(later.id)).toEqual([day(3)]);
      await reconcile(later.id, 5);
      expect((await rows(later.id)).map((row) => row.scheduled_date)).toEqual([day(3), day(4), day(5)]);
    });

    it("keeps today's task when only later days change and keeps one row per day", async () => {
      const { id } = await routine(-1);
      const before = await rows(id);
      await ok(admin.from("task_recurrence_rules").update({ interval_count: 2 }).eq("id", id));
      expect(stable(await rows(id))).toEqual(stable(before));
    });

    it("pauses and resumes with today visible exactly once", async () => {
      const { id } = await routine(-1);
      await ok(admin.from("task_recurrence_rules").update({ paused: true }).eq("id", id));
      expect(await visible(id)).toEqual([]);
      await ok(admin.from("task_recurrence_rules").update({ paused: false }).eq("id", id));
      expect(await visible(id)).toEqual([day(0)]);
      expect(await rows(id)).toHaveLength(2);
      const future = await routine(6);
      await ok(admin.from("task_recurrence_rules").update({ paused: true }).eq("id", future.id));
      await ok(admin.from("task_recurrence_rules").update({ paused: false }).eq("id", future.id));
      expect(await visible(future.id)).toEqual([day(6)]);
    });

    it("counts a moved day once against a finite routine", async () => {
      const { id } = await routine(4, { end_type: "after_count", occurrence_count: 2 });
      await ok(admin.from("task_recurrence_rules").update({ starts_on: day(1) }).eq("id", id));
      await reconcile(id, 9);
      expect((await rows(id)).map((row) => row.scheduled_date)).toEqual([day(1), day(2)]);
    });
  });

  describe("lists", () => {
    it("deletes a list whose routine has days elsewhere, and undo puts both back", async () => {
      const oldList = await makeList("Old"), newList = await makeList("New");
      const { id } = await routine(-2, {}, oldList);
      const today = (await rows(id)).at(-1)!;
      await ok(run("move_task", { p_task_id: today.id, p_target_list_id: newList }));
      expect((await template(id)).list_id).toBe(newList);
      const before = await rows(id), undo = randomUUID();
      await ok(run("delete_list_with_undo", { p_undo_id: undo, p_list_id: newList }));
      expect((await rows(id)).map((row) => [row.scheduled_date, row.list_id])).toEqual([[day(-2), oldList], [day(-1), oldList]]);
      expect(await rule(id)).toBeUndefined();
      await reconcile(id, 3);
      expect(await rows(id)).toHaveLength(2);
      await ok(run("restore_deleted", { p_undo_id: undo }));
      expect(stable(await rows(id))).toEqual(stable(before));
      await reconcile(id, 1);
      expect(await visible(id)).toEqual([day(1)]);
      // The plain delete used by agents and the API follows the same rules.
      await ok(admin.from("lists").delete().eq("id", newList));
      expect((await rows(id)).every((row) => row.list_id === oldList)).toBe(true);
      await ok(admin.from("lists").delete().eq("id", oldList));
      expect(await template(id)).toBeUndefined();
    });

    it("moves a task to an exact position in one step and validates the order", async () => {
      const from = await makeList("From"), to = await makeList("To");
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      await ok(admin.from("tasks").insert(ids.map((id, index) => ({ id, user_id: owner.userId, list_id: index ? to : from, title: `T${index}`, sort_order: (index + 1) * 1000 }))));
      const wrong = await run("move_task_to_position", { p_task_id: ids[0], p_target_list_id: to, p_task_ids: [ids[1], ids[0], randomUUID()] });
      expect(wrong.error).not.toBeNull();
      expect((await ok(admin.from("tasks").select("list_id").eq("id", ids[0])))[0].list_id).toBe(from);
      await ok(run("move_task_to_position", { p_task_id: ids[0], p_target_list_id: to, p_task_ids: [ids[1], ids[0], ids[2]] }));
      expect((await ok(admin.from("tasks").select("id").eq("list_id", to).order("sort_order"))).map((row) => row.id)).toEqual([ids[1], ids[0], ids[2]]);
      const moved = await routine(0, {}, from);
      await ok(run("move_task_to_position", { p_task_id: moved.taskId, p_target_list_id: to, p_task_ids: [moved.taskId, ids[1], ids[0], ids[2]] }));
      expect((await template(moved.id)).list_id).toBe(to);
    });
  });
});

describe("access, retention and reminders", () => {
  it("removing or switching off an allowed email ends the account's access at once", async () => {
    for (const action of ["delete", "deactivate"] as const) {
      const owner = await createTestOwner();
      try {
        const id = randomUUID();
        await ok(admin.from("api_credentials").insert({ id, user_id: owner.userId, name: "Agent", provider: "custom", token_prefix: `stk_${id}`, token_hash: "x", scopes: ["tasks:read"] }));
        await ok(admin.from("integration_accounts").insert({ user_id: owner.userId, provider: "google_workspace", status: "healthy", encrypted_credentials: "sealed" }));
        const allowed = admin.from("allowed_emails");
        await ok(action === "delete" ? allowed.delete().eq("email", owner.email) : allowed.update({ is_active: false }).eq("email", owner.email));
        expect((await ok(admin.from("users").select("is_active").eq("id", owner.userId)))[0].is_active).toBe(false);
        expect((await ok(admin.from("api_credentials").select("revoked_at").eq("id", id)))[0].revoked_at).not.toBeNull();
        expect((await ok(admin.from("integration_accounts").select("status,encrypted_credentials").eq("user_id", owner.userId)))[0]).toEqual({ status: "revoked", encrypted_credentials: null });
        expect((await owner.client.from("lists").select("id")).data).toEqual([]);
        // Nothing the person saved is lost.
        expect(await ok(admin.from("lists").select("id").eq("user_id", owner.userId))).toHaveLength(1);
      } finally { await owner.cleanup(); }
    }
  });

  it("deleting an account removes its lists, routines across lists, tasks and events", async () => {
    const owner = await createTestOwner();
    const list = randomUUID(), task = randomUUID();
    await ok(admin.from("lists").insert({ id: list, user_id: owner.userId, name: "Second" }));
    await ok(admin.from("tasks").insert({ id: task, user_id: owner.userId, list_id: owner.listId, title: "Daily", due_date: day(-1), timezone: zone }));
    const rule = randomUUID();
    await ok(admin.from("task_recurrence_rules").insert({ id: rule, user_id: owner.userId, task_id: task, frequency: "daily", starts_on: day(-1), timezone: zone }));
    await ok(admin.rpc("reconcile_routine_occurrences", { p_request_user_id: owner.userId }));
    const today = await ok(admin.from("tasks").select("id").eq("routine_id", rule).eq("occurrence_status", "pending"));
    await ok(admin.rpc("move_task", { p_task_id: today[0].id, p_target_list_id: list, p_request_user_id: owner.userId }));
    const parent = randomUUID();
    await ok(admin.from("tasks").insert({ id: parent, user_id: owner.userId, list_id: list, title: "Parent", due_date: day(0) }));
    await ok(admin.from("subtasks").insert([1, 2].map((n) => ({ user_id: owner.userId, task_id: parent, title: `Step ${n}`, due_date: day(0), sort_order: n }))));
    const calendars = await ok(admin.from("calendars").select("id").eq("user_id", owner.userId));
    if (calendars[0]) await ok(admin.from("calendar_events").insert({ user_id: owner.userId, calendar_id: calendars[0].id, task_id: parent, title: "Block", all_day: true, start_date: day(0), end_date: day(1), timezone: zone }));
    await owner.cleanup();
    for (const table of ["users", "lists", "tasks", "routine_templates", "outbox_events"]) {
      expect(await ok(admin.from(table).select("id").eq(table === "users" ? "id" : "user_id", owner.userId))).toEqual([]);
    }
  });

  it("cleans up bookkeeping after 60 days and leaves tasks alone", async () => {
    const owner = await createTestOwner();
    try {
      const old = noon(-61), recent = noon(-59);
      const task = randomUUID();
      await ok(admin.from("tasks").insert({ id: task, user_id: owner.userId, list_id: owner.listId, title: "Ancient", is_completed: true, completed_at: noon(-400), created_at: noon(-400) }));
      await ok(admin.from("outbox_events").delete().eq("user_id", owner.userId));
      const event = (key: string, created_at: string) => ({ user_id: owner.userId, aggregate_type: "task", aggregate_id: task, event_type: "task.upserted", payload: {}, idempotency_key: key, created_at });
      await ok(admin.from("outbox_events").insert([event("old", old), event("recent", recent)]));
      const retry = (key: string, created_at: string) => ({ user_id: owner.userId, actor_id: "a", idempotency_key: key, request_fingerprint: "f", created_at, expires_at: created_at });
      await ok(admin.from("idempotency_records").insert([retry("old", old), retry("recent", recent)]));
      const snapshot = (created_at: string) => ({ id: randomUUID(), user_id: owner.userId, kind: "task", payload: {}, created_at });
      await ok(admin.from("deleted_snapshots").insert([snapshot(old), snapshot(recent)]));
      const code = (code_hash: string, expires_at: string) => ({ code_hash, user_id: owner.userId, client_id: "c", redirect_uri: "https://example.invalid", resource: "r", scopes: ["tasks:read"], challenge: "c", expires_at });
      await ok(admin.from("oauth_codes").insert([code(`old-${task}`, old), code(`recent-${task}`, recent)]));
      expect(await ok(admin.rpc("cleanup_expired_records"))).toMatchObject({ outboxEvents: 1, idempotencyRecords: 1, oauthCodes: 1, deletedSnapshots: 1 });
      for (const table of ["outbox_events", "idempotency_records", "deleted_snapshots", "oauth_codes"]) {
        expect(await ok(admin.from(table).select("*").eq("user_id", owner.userId))).toHaveLength(1);
      }
      expect(await ok(admin.from("tasks").select("id").eq("id", task))).toHaveLength(1);
      expect((await admin.rpc("cleanup_expired_records", { p_retention: "1 day" })).error?.code).toBe("22023");
      expect((await owner.client.rpc("cleanup_expired_records")).error).not.toBeNull();
    } finally { await owner.cleanup(); }
  });

  it("a rejected replacement reminder leaves the existing one scheduled", async () => {
    const owner = await createTestOwner();
    try {
      const task = randomUUID();
      await ok(admin.from("tasks").insert({ id: task, user_id: owner.userId, list_id: owner.listId, title: "Call" }));
      const replace = (kind: string) => admin.rpc("replace_task_reminder", { p_task_id: task, p_kind: kind, p_remind_at: noon(1), p_relative_minutes: null, p_channels: ["poke"], p_request_user_id: owner.userId });
      const first = await ok(replace("absolute"));
      expect((await replace("relative")).error).not.toBeNull();
      const scheduled = () => ok(admin.from("task_reminders").select("id").eq("task_id", task).eq("status", "scheduled"));
      expect(await scheduled()).toEqual([{ id: first.id }]);
      const both = await Promise.all([replace("absolute"), replace("absolute")]);
      expect(both.every((result) => result.error === null)).toBe(true);
      expect(await scheduled()).toHaveLength(1);
    } finally { await owner.cleanup(); }
  });
});
