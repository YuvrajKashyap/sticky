import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getRun, start } from "workflow/api";
import type { ActorContext } from "@sticky/contracts";
import { occurrenceLocalDay } from "@sticky/domain";
import { createApiApp } from "../../apps/api/src/app";
import { idempotent } from "../../apps/api/src/idempotency";
import { repairDailyAgendaWorkflows } from "../../apps/api/src/services/daily-agenda-settings";
import { loadDailyAgendaItems } from "../../apps/api/src/services/daily-agenda";
import { deliverDueReminders } from "../../apps/api/src/services/notifications";
import { recoverReminders } from "../../apps/api/src/services/reminder-policy";
import { createTestOwner, testEnvironment } from "./fixtures";

vi.mock("workflow/api", () => ({ start: vi.fn(), getRun: vi.fn() }));
vi.mock("@/lib/supabase/admin", async () => ({ createSupabaseAdminClient: () => testEnvironment().admin }));

const { admin } = testEnvironment();
const zone = "America/Chicago";
const app = createApiApp();
type Owner = Awaited<ReturnType<typeof createTestOwner>>;

function day(offset: number) {
  const value = new Date(`${occurrenceLocalDay(zone)}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}
async function ok<T>(query: PromiseLike<{ data: T; error: { message: string } | null }>) {
  const result = await query;
  expect(result.error).toBeNull();
  return result.data as NonNullable<T>;
}

describe("commands, recovery and agents on the real database", () => {
  let owner: Owner;
  let other: Owner;
  beforeAll(async () => { owner = await createTestOwner(); other = await createTestOwner(); });
  afterAll(async () => { await owner?.cleanup(); await other?.cleanup(); });
  beforeEach(() => {
    vi.mocked(start).mockReset().mockImplementation(async () => ({ runId: `run-${randomUUID()}` }) as never);
    vi.mocked(getRun).mockReset();
    return () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); };
  });

  async function call(method: string, path: string, body?: object, options: { token?: string; key?: string } = {}) {
    const response = await app.request(`http://localhost${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${options.token ?? owner.session.access_token}`,
        "Content-Type": "application/json", "Idempotency-Key": options.key ?? randomUUID(),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  const rpc = (name: string, args: object, options?: { token?: string; key?: string }) =>
    call("POST", "/api/v1/web-command", { kind: "rpc", name, args }, options);
  const table = (name: string, action: string, payload?: object, id?: string) =>
    call("POST", "/api/v1/web-command", { kind: "table", table: name, action, payload, filters: id ? [{ field: "id", value: id }] : [] });
  async function addTask(values: Record<string, unknown> = {}, user = owner) {
    const id = randomUUID();
    await ok(admin.from("tasks").insert({ id, user_id: user.userId, list_id: user.listId, title: "Task", ...values }));
    return id;
  }
  async function addRoutine() {
    const taskId = await addTask({ title: "Practice", due_date: day(0), timezone: zone });
    const id = randomUUID();
    expect((await table("task_recurrence_rules", "insert", { id, user_id: owner.userId, task_id: taskId, frequency: "daily", starts_on: day(0), timezone: zone })).status).toBe(200);
    return { id, taskId };
  }
  const actor = (key: string): ActorContext => ({
    userId: owner.userId, actorType: "human", actorId: owner.userId, credentialId: null, scopes: new Set(["tasks:read", "tasks:write"]),
    requestId: randomUUID(), idempotencyKey: key, providerUserId: null, accessToken: owner.session.access_token,
  });

  describe("web commands", () => {
    it("deletes, retries, and restores a repeating task", async () => {
      const { taskId } = await addRoutine();
      const undo = randomUUID();
      const args = { p_undo_id: undo, p_task_id: taskId, p_scope: "routine" };
      const first = await rpc("delete_task_with_undo", args);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      // A lost response is retried under a new key after the task is already gone.
      const retried = await rpc("delete_task_with_undo", args);
      expect(retried.body.data.result.data).toEqual(first.body.data.result.data);
      expect(await ok(admin.from("tasks").select("id").eq("id", taskId))).toEqual([]);
      for (let attempt = 0; attempt < 2; attempt += 1) expect((await rpc("restore_deleted", { p_undo_id: undo })).status).toBe(200);
      expect(await ok(admin.from("tasks").select("id").eq("id", taskId))).toHaveLength(1);
    });

    it("answers refusals with their real status and never touches another account", async () => {
      const foreign = await addTask({}, other);
      expect((await rpc("delete_task_with_undo", { p_undo_id: randomUUID(), p_task_id: foreign, p_scope: "task" })).status).toBeGreaterThanOrEqual(403);
      expect((await rpc("delete_list_with_undo", { p_undo_id: randomUUID(), p_list_id: other.listId })).status).toBeGreaterThanOrEqual(403);
      expect(await ok(admin.from("tasks").select("id").eq("id", foreign))).toHaveLength(1);
      expect((await rpc("restore_deleted", { p_undo_id: randomUUID() })).status).toBe(404);
      const mine = await addTask();
      expect((await rpc("delete_task_with_undo", { p_undo_id: randomUUID(), p_task_id: mine, p_scope: "everything" })).status).toBe(422);
      const undo = randomUUID();
      expect((await rpc("delete_task_with_undo", { p_undo_id: undo, p_task_id: mine, p_scope: "task" })).status).toBe(200);
      expect((await rpc("restore_deleted", { p_undo_id: undo }, { token: other.session.access_token })).status).toBeGreaterThanOrEqual(403);
    });

    it("moves a task to an exact position in another list", async () => {
      const listId = randomUUID();
      await ok(admin.from("lists").insert({ id: listId, user_id: owner.userId, name: "Target" }));
      const [first, second] = [await addTask({ list_id: listId, sort_order: 1 }), await addTask({ list_id: listId, sort_order: 2 })];
      const moved = await addTask();
      const response = await rpc("move_task_to_position", { p_task_id: moved, p_target_list_id: listId, p_task_ids: [first, moved, second] });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const order = await ok(admin.from("tasks").select("id").eq("list_id", listId).order("sort_order")) as Array<{ id: string }>;
      expect(order.map((row) => row.id)).toEqual([first, moved, second]);
    });

    it.each(["move_task_to_position", "reorder_tasks"])("%s ignores neighbours that were completed, moved or deleted elsewhere", async (name) => {
      const listId = randomUUID();
      await ok(admin.from("lists").insert({ id: listId, user_id: owner.userId, name: `Busy ${name}` }));
      const add = (sort_order: number, values = {}) => addTask({ list_id: listId, sort_order, ...values });
      const [first, completed, elsewhere, second] = [await add(1), await add(2, { is_completed: true, completed_at: new Date().toISOString() }), await add(3, { list_id: owner.listId }), await add(4)];
      const foreign = await addTask({ sort_order: 7 }, other);
      const task = await add(5, name === "reorder_tasks" ? {} : { list_id: owner.listId });
      const untouched = () => ok(admin.from("tasks").select("id,list_id,sort_order").in("id", [completed, elsewhere, foreign]).order("id"));
      const before = await untouched();

      const order = [second, completed, elsewhere, randomUUID(), foreign, task, first];
      const response = await rpc(name, name === "reorder_tasks"
        ? { p_list_id: listId, p_task_ids: order }
        : { p_task_id: task, p_target_list_id: listId, p_task_ids: order });

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const active = await ok(admin.from("tasks").select("id").eq("list_id", listId).eq("is_completed", false).order("sort_order"));
      expect(active.map((row) => row.id)).toEqual([second, task, first]);
      expect(await untouched()).toEqual(before);
    });

    it("still refuses to move someone else's task or move into their list", async () => {
      const foreign = await addTask({}, other);
      const mine = await addTask();
      expect((await rpc("move_task_to_position", { p_task_id: foreign, p_target_list_id: owner.listId, p_task_ids: [foreign] })).status).toBe(403);
      expect((await rpc("move_task_to_position", { p_task_id: mine, p_target_list_id: other.listId, p_task_ids: [mine] })).status).toBe(403);
      expect((await rpc("reorder_tasks", { p_list_id: other.listId, p_task_ids: [foreign] })).status).toBe(403);
    });

    it("turns repeat off and back on, and lists a paused routine until it resumes", async () => {
      const { id, taskId } = await addRoutine();
      const [rule] = await ok(admin.from("task_recurrence_rules").select("*").eq("id", id)) as Array<Record<string, unknown>>;
      expect((await table("task_recurrence_rules", "delete", undefined, id)).status).toBe(200);
      expect(await ok(admin.from("tasks").select("routine_id,due_date").eq("id", taskId))).toEqual([{ routine_id: null, due_date: day(0) }]);
      const saved = Object.fromEntries(Object.entries(rule).filter(([field]) => !["created_at", "updated_at"].includes(field)));
      const undo = await table("task_recurrence_rules", "insert", saved);
      expect(undo.status, JSON.stringify(undo.body)).toBe(200);
      expect(await ok(admin.from("tasks").select("routine_id").eq("id", taskId))).toEqual([{ routine_id: id }]);

      const pausedIds = async (path: string) => (await call("GET", path)).body.data.pausedRoutines.map((item: { id: string }) => item.id);
      expect((await table("task_recurrence_rules", "update", { paused: true }, id)).status).toBe(200);
      expect(await pausedIds("/api/v1/workspace/board")).toContain(id);
      expect((await table("task_recurrence_rules", "update", { paused: false }, id)).status).toBe(200);
      expect(await pausedIds("/api/v1/workspace/board")).not.toContain(id);
      expect(await ok(admin.from("tasks").select("occurrence_status").eq("routine_id", id).eq("scheduled_date", day(0)))).toEqual([{ occurrence_status: "pending" }]);
    });

    it("refuses a made-up timezone", async () => {
      expect((await table("tasks", "insert", { id: randomUUID(), list_id: owner.listId, title: "Bad", timezone: "Mars/Olympus" })).status).toBe(422);
    });
  });

  describe("requests that are repeated or interrupted", () => {
    const records = (key: string) => ok(admin.from("idempotency_records").select("*").eq("user_id", owner.userId).eq("idempotency_key", key)) as Promise<Array<Record<string, unknown>>>;

    it("runs once, replays the answer, and starts over only after the lock or answer expires", async () => {
      const key = randomUUID();
      const work = vi.fn(async () => ({ count: work.mock.calls.length }));
      expect(await idempotent(actor(key), "test", {}, work)).toEqual({ value: { count: 1 }, replayed: false });
      expect(await idempotent(actor(key), "test", {}, work)).toEqual({ value: { count: 1 }, replayed: true });
      await expect(idempotent(actor(key), "test", { changed: true }, work)).rejects.toMatchObject({ status: 409 });

      // A worker that crashed mid-request leaves an unfinished record behind.
      await ok(admin.from("idempotency_records").update({ completed_at: null }).eq("idempotency_key", key));
      await expect(idempotent(actor(key), "test", {}, work)).rejects.toMatchObject({ status: 409 });
      await ok(admin.from("idempotency_records").update({ locked_until: "2020-01-01T00:00:00Z" }).eq("idempotency_key", key));
      const raced = await Promise.allSettled([idempotent(actor(key), "test", {}, work), idempotent(actor(key), "test", {}, work)]);
      expect(work).toHaveBeenCalledTimes(2);
      expect(raced.some((result) => result.status === "fulfilled")).toBe(true);

      await ok(admin.from("idempotency_records").update({ expires_at: "2020-01-01T00:00:00Z" }).eq("idempotency_key", key));
      expect(await idempotent(actor(key), "test", { changed: true }, work)).toEqual({ value: { count: 3 }, replayed: false });
    });

    it("reports a saved change as saved even when later steps fail", async () => {
      vi.stubEnv("WORKFLOW_ENABLED", "true");
      vi.mocked(start).mockRejectedValue(new Error("Workflow service unavailable"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const key = randomUUID();
      const body = { listId: owner.listId, title: `Only once ${key}` };
      const first = await call("POST", "/api/v1/tasks", body, { key });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect((await call("POST", "/api/v1/tasks", body, { key })).body.data.task.id).toBe(first.body.data.task.id);
      expect(await ok(admin.from("tasks").select("id").eq("title", body.title))).toHaveLength(1);
    });

    it("never stores a new API key, and shows it once", async () => {
      const key = randomUUID();
      const body = { name: "Agent", provider: "codex", providerUserId: null, scopes: ["tasks:read"] };
      const created = await call("POST", "/api/v1/credentials", body, { key });
      expect(created.body.data.token).toMatch(/^stk_/);
      expect(JSON.stringify(await records(key))).not.toContain(created.body.data.token.split("_").at(-1));
      const repeated = await call("POST", "/api/v1/credentials", body, { key });
      expect(repeated.status).toBe(409);
      expect(JSON.stringify(repeated.body)).not.toContain("stk_");
    });
  });

  it("gives agents the same delete choices and keeps Google in the person's hands", async () => {
    const created = await call("POST", "/api/v1/credentials", {
      name: "Agent", provider: "codex", providerUserId: null,
      scopes: ["tasks:read", "tasks:write", "tasks:destructive", "integrations:read", "integrations:write"],
    });
    const token = created.body.data.token as string;
    const remove = (id: string, scope?: string) => call("DELETE", `/api/v1/tasks/${id}`, { confirmation: { confirmed: true, summary: `delete ${id}` }, ...(scope ? { scope } : {}) }, { token });
    const today = await addRoutine();
    expect((await remove(today.taskId)).body.data).toEqual({ deleted: true, scope: "occurrence" });
    expect(await ok(admin.from("task_recurrence_rules").select("id").eq("id", today.id))).toHaveLength(1);
    const all = await addRoutine();
    expect((await remove(all.taskId, "routine")).body.data).toEqual({ deleted: true, scope: "routine" });
    expect(await ok(admin.from("tasks").select("id").eq("routine_id", all.id).eq("occurrence_status", "pending"))).toEqual([]);
    expect((await remove(await addTask())).body.data).toEqual({ deleted: true, scope: "task" });

    expect((await call("DELETE", "/api/v1/integrations/google", undefined, { token })).status).toBe(403);
    expect((await call("GET", "/api/v1/integrations/google/lists", undefined, { token })).status).toBe(403);
  });

  describe("reminders", () => {
    async function remind(minutesAgo: number, user = owner, values: Record<string, unknown> = {}) {
      const taskId = await addTask({ title: `Reminder ${randomUUID()}`, ...values }, user);
      const id = randomUUID();
      await ok(admin.from("task_reminders").insert({ id, user_id: user.userId, task_id: taskId, kind: "absolute", remind_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), channels: ["poke"] }));
      return { id, taskId };
    }
    const status = async (id: string) => (await ok(admin.from("task_reminders").select("status").eq("id", id)) as Array<{ status: string }>)[0].status;
    function stubPoke(fail: (message: string) => boolean = () => false) {
      const sent: string[] = [];
      const network = globalThis.fetch;
      vi.stubEnv("POKE_API_KEY", "local-test-key");
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (new URL(url).hostname === "127.0.0.1") return network(input, init);
        const message = String(init?.body);
        if (fail(message)) return new Response("down", { status: 503 });
        sent.push(message);
        return Response.json({ success: true });
      });
      return sent;
    }

    it("delivers missed reminders oldest first, past a failing one, exactly once", async () => {
      await ok(admin.from("task_reminders").update({ status: "cancelled" }).eq("status", "scheduled"));
      const [newest, broken, oldest, stale] = [await remind(5), await remind(20), await remind(60), await remind(60 * 72)];
      const inactive = await remind(10, owner, { is_completed: true, completed_at: new Date().toISOString() });
      const foreign = await remind(15, other);
      await ok(admin.from("users").update({ role: "member" }).eq("id", other.userId));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const link = randomUUID();
      await ok(admin.from("api_credentials").insert({ id: link, user_id: owner.userId, name: "Poke", provider: "poke", provider_user_id: "test", token_prefix: link, token_hash: link, scopes: [] }));
      const sent = stubPoke((message) => message.includes(broken.taskId));
      expect(await deliverDueReminders()).toEqual({ processed: 6, delivered: 2, skipped: 2, failed: 2 });
      expect(sent.map((message) => [newest, oldest].findIndex((item) => message.includes(item.taskId)))).toEqual([1, 0]);
      expect(await Promise.all([newest, oldest, broken, stale, inactive, foreign].map((item) => status(item.id))))
        .toEqual(["delivered", "delivered", "scheduled", "failed", "cancelled", "scheduled"]);
      for (let attempt = 0; attempt < 4; attempt += 1) await deliverDueReminders();
      expect(await status(broken.id)).toBe("failed");
      expect(sent).toHaveLength(2);
      await ok(admin.from("users").update({ role: "owner" }).eq("id", other.userId));
    });

    it("restarts only reminders that are overdue or never got a workflow", async () => {
      vi.stubEnv("WORKFLOW_ENABLED", "true");
      await ok(admin.from("task_reminders").update({ status: "cancelled" }).eq("status", "scheduled"));
      const overdue = await remind(30);
      const upcoming = await remind(-600);
      await ok(admin.from("task_reminders").update({ workflow_run_id: "healthy" }).eq("id", upcoming.id));
      await remind(30, other);
      expect(await recoverReminders({ userId: owner.userId })).toBe(1);
      expect(vi.mocked(start).mock.calls.map(([, args]) => (args as unknown as unknown[])[0])).toEqual([overdue.id]);
    });
  });

  it("builds the agenda from today's routine days and overdue work", async () => {
    const { id, taskId } = await addRoutine();
    // As if the app was last opened yesterday.
    await ok(admin.from("routine_templates").update({ tracking_since: day(-1), scan_from: day(-1) }).eq("id", id));
    await ok(admin.from("tasks").delete().eq("id", taskId));
    await ok(admin.from("routine_templates").update({ excluded_dates: [] }).eq("id", id));
    const late = await addTask({ title: "Late", due_date: day(-3) });
    const items = await loadDailyAgendaItems(owner.userId, day(0));
    expect(items.dueTasks.some((task) => task.title === "Practice")).toBe(true);
    expect(items.overdueTasks.map((task) => task.id)).toContain(late);
    expect(items.overdueTasks.some((task) => task.title === "Practice")).toBe(false);
  });

  it("restarts agenda runs that died or belong to an older deployment", async () => {
    vi.stubEnv("WORKFLOW_ENABLED", "true");
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_new");
    const save = (runId: string | null) => ok(admin.from("user_preferences").update({ daily_agenda_enabled: true, daily_agenda_workflow_run_id: runId }).eq("user_id", owner.userId));
    const read = async () => (await ok(admin.from("user_preferences").select("daily_agenda_workflow_run_id,daily_agenda_schedule_version").eq("user_id", owner.userId)) as Array<Record<string, unknown>>)[0];
    const run = (state: string) => vi.mocked(getRun).mockReturnValue({ exists: Promise.resolve(true), status: Promise.resolve(state) } as never);

    run("running");
    await save("run-1@dpl_new");
    const healthy = await read();
    await repairDailyAgendaWorkflows();
    expect(await read()).toEqual(healthy);

    for (const [stored, state] of [["run-1@dpl_new", "failed"], ["run-1@dpl_old", "running"], ["run-1", "running"], [null, "running"]] as const) {
      run(state);
      await save(stored);
      const before = await read();
      await repairDailyAgendaWorkflows();
      const after = await read();
      expect(after.daily_agenda_workflow_run_id).toMatch(/^run-.+@dpl_new$/);
      expect(after.daily_agenda_schedule_version).toBe(Number(before.daily_agenda_schedule_version) + 1);
      expect(vi.mocked(start)).toHaveBeenCalledWith(expect.anything(), [owner.userId, after.daily_agenda_schedule_version, true]);
    }
  });

  it("runs every daily chore from the one scheduled request", async () => {
    vi.stubEnv("WORKFLOW_ENABLED", "true");
    vi.stubEnv("CRON_SECRET", "local-cron-secret");
    vi.mocked(getRun).mockReturnValue({ exists: Promise.resolve(false) } as never);
    await ok(admin.from("task_reminders").update({ status: "cancelled" }).eq("status", "scheduled"));
    const taskId = await addTask({ title: "Overdue reminder" });
    await ok(admin.from("task_reminders").insert({ user_id: owner.userId, task_id: taskId, kind: "absolute", remind_at: new Date(Date.now() - 600_000).toISOString(), channels: ["poke"] }));
    const key = randomUUID();
    const longAgo = new Date(Date.now() - 61 * 86_400_000).toISOString();
    await ok(admin.from("idempotency_records").insert({ user_id: owner.userId, actor_id: owner.userId, idempotency_key: key, request_fingerprint: "old", locked_until: longAgo, expires_at: longAgo, completed_at: longAgo, created_at: longAgo }));

    const { GET } = await import("../../src/app/api/recurrence/catch-up/route");
    const { NextRequest } = await import("next/server");
    const visit = (secret: string) => GET(new NextRequest("http://localhost/api/recurrence/catch-up", { headers: { Authorization: `Bearer ${secret}` } }));
    expect((await visit("wrong")).status).toBe(401);
    const response = await visit("local-cron-secret");
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ ok: true, remindersRecovered: 1, agendas: { failed: 0 } });
    expect(body.agendas.restarted).toBeGreaterThan(0);
    expect(body.cleaned.idempotencyRecords).toBeGreaterThan(0);
    expect(await ok(admin.from("idempotency_records").select("id").eq("idempotency_key", key))).toEqual([]);
    expect(await ok(admin.from("tasks").select("id").eq("id", taskId))).toHaveLength(1);
  });
});
