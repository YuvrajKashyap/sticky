import { randomBytes } from "node:crypto";
import { readWorkspaceRecords } from "@sticky/data";
import type { ActorContext, ApiSuccess } from "@sticky/contracts";
import {
  apiCredentialCreateSchema,
  calendarRangeSchema,
  completeTaskSchema,
  createCalendarEventSchema,
  createListSchema,
  createReminderSchema,
  createSubtaskSchema,
  createTaskSchema,
  deleteTaskScopeSchema,
  destructiveConfirmationSchema,
  moveTaskSchema,
  isNamedTimeZone,
  reorderSubtasksSchema,
  snoozeReminderSchema,
  updateListSchema,
  updateCalendarEventSchema,
  updateTaskSchema,
  updateSubtaskSchema,
  timeBlockTaskSchema,
} from "@sticky/contracts";
import { requireDestructiveConfirmation, requireScope, StickyDomainError } from "@sticky/domain";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { errorResponse } from "./errors";
import { idempotent } from "./idempotency";
import { agentRateLimit, authenticate, enforceOrigin, requestContext, type ApiVariables } from "./middleware";
import { createMcpApp } from "./mcp";
import { startOutbox } from "./outbox";
import { createOAuthApp } from "./oauth-routes";
import { oauthConnectionName } from "./oauth-clients";
import { createCredentialToken, getRuntime } from "./runtime";
import { dailyAgendaSettingsSchema, getDailyAgendaSettings, sendDailyAgendaTest, updateDailyAgendaSettings } from "./services/daily-agenda-settings";
import {
  finishGoogleConnection,
  googleAuthorizationUrl,
  listGoogleCalendars,
  listGoogleTaskLists,
  pushOutboxEvent,
  selectGoogleCalendars,
  selectGoogleLists,
} from "./services/google";
import { deliverDueReminders } from "./services/notifications";
import {
  recoverRemindersOnLoad,
  replaceTaskReminder,
  scheduleReminderWorkflow,
  syncTaskReminder,
} from "./services/reminder-policy";

type Env = { Variables: ApiVariables };
const googleOAuthCookie = "sticky_google_oauth";
const googleOAuthCookiePath = "/api/webhooks/google/oauth";

const googleBulkSyncConfirmationSchema = z.object({
  acknowledgedSeparationPreference: z.literal(true),
  confirmedBulkCopy: z.literal(true),
  confirmationPhrase: z.literal("SYNC GOOGLE INTO STICKY"),
});


function success<T>(c: Context<Env>, data: T, replayed = false) {
  return c.json<ApiSuccess<T>>({
    data,
    meta: { requestId: c.get("requestId"), ...(replayed ? { idempotentReplay: true } : {}) },
  });
}

function parseJson<T>(c: Context<Env>, schema: z.ZodType<T>): Promise<T> {
  return c.req.json().then((body) => schema.parse(body));
}

async function mutate<T>(c: Context<Env>, body: unknown, operation: () => Promise<T>) {
  const execution = await idempotent(c.get("actor"), `${c.req.method}:${c.req.path}`, body, operation);
  if (!execution.replayed) await startOutbox(c.get("actor").userId);
  return success(c, execution.value, execution.replayed);
}

function requireCron(c: Context) {
  const secret = process.env.CRON_SECRET;
  const supplied = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (!secret || supplied !== secret) throw new StickyDomainError("unauthorized", "Invalid worker credential.", 401);
}

/** The database explains its own refusals; pass those on instead of a generic failure. */
function databaseRefusal(error: { message: string; code?: string }) {
  const details = { databaseCode: error.code };
  switch (error.code) {
    case "42501": return new StickyDomainError("forbidden", error.message, 403, details);
    case "P0002": return new StickyDomainError("not_found", error.message, 404, details);
    case "P0001": case "22023": return new StickyDomainError("validation_error", error.message, 422, details);
    case "PT409": case "23505": return new StickyDomainError("conflict", error.message, 409, details);
    default: return new StickyDomainError("internal_error", error.message, 500, details);
  }
}

// These check ownership themselves and answer a retry after the row is gone.
const undoCommands = new Set(["delete_task_with_undo", "clear_completed_with_undo", "delete_list_with_undo", "restore_deleted"]);

const webCommandColumns: Record<string, ReadonlySet<string>> = {
  user_state: new Set(["selected_list_id", "search_query", "last_opened_at"]),
  user_preferences: new Set(["completed_open_by_list", "density", "color_mode", "board_style", "task_view_filter", "task_sort_mode", "interface_size_mode", "interface_scale", "interface_auto_bias"]),
  lists: new Set(["id", "user_id", "name", "color", "sort_order", "is_visible_on_board", "archived_at"]),
  tasks: new Set(["id", "user_id", "list_id", "title", "details", "color", "due_date", "due_time", "timezone", "is_completed", "completed_at", "sort_order", "completed_sort_order"]),
  subtasks: new Set(["id", "user_id", "task_id", "title", "due_date", "is_completed", "completed_at", "sort_order"]),
  task_recurrence_rules: new Set(["id", "user_id", "task_id", "frequency", "interval_count", "days_of_week", "month_day", "month_days", "starts_on", "end_type", "end_date", "occurrence_count", "timezone", "paused"]),
};

function validateWebCommandPayload(table: string, action: string, payload: unknown, userId: string) {
  if (action === "delete") return;
  const rows = Array.isArray(payload) ? payload : [payload];
  if (!rows.length || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new StickyDomainError("validation_error", "This save command has an invalid payload.", 422);
  }
  const allowed = webCommandColumns[table];
  for (const row of rows as Array<Record<string, unknown>>) {
    const rejected = Object.keys(row).filter((key) => !allowed.has(key));
    if (rejected.length) throw new StickyDomainError("validation_error", "This save command contains fields Sticky does not allow.", 422, { rejected });
    if ("timezone" in row && !(typeof row.timezone === "string" && isNamedTimeZone(row.timezone))) {
      throw new StickyDomainError("validation_error", "Use a valid IANA timezone, such as America/Chicago.", 422);
    }
    if ("user_id" in row && row.user_id !== userId) throw new StickyDomainError("forbidden", "A save cannot target another account.", 403);
  }
}

/** Runs after the change is saved, so it reports problems without failing the save. */
async function recordActivity(events: Record<string, unknown> | Array<Record<string, unknown>>) {
  try {
    const { error } = await getRuntime().db.from("task_activity").insert(events);
    if (error) throw error;
  } catch (error) {
    console.error("Sticky could not write an activity record", { error });
  }
}

async function recordWebCommand(actor: ActorContext, table: string, action: string, rows: Array<Record<string, unknown>>) {
  const events = rows.filter((row) => row.id).map((row) => ({
    user_id: actor.userId,
    task_id: table === "tasks" && action !== "delete" ? row.id : table === "subtasks" ? row.task_id : null,
    list_id: table === "lists" && action !== "delete" ? row.id : table === "tasks" && action !== "delete" ? row.list_id : null,
    action: `${table}.${action}`,
    actor_type: "human",
    actor_id: actor.actorId,
    source: "web",
    request_id: actor.requestId,
    idempotency_key: actor.idempotencyKey,
    metadata: action === "delete" ? { deletedId: row.id } : {},
  }));
  if (events.length) await recordActivity(events);
}

async function assertOwnedRows(table: string, ids: string[], userId: string) {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (!uniqueIds.length) return;
  const { data, error } = await getRuntime().db.from(table).select("id").eq("user_id", userId).in("id", uniqueIds);
  if (error) throw error;
  if ((data?.length ?? 0) !== uniqueIds.length) {
    throw new StickyDomainError("forbidden", "This command includes a record outside your Sticky workspace.", 403);
  }
}

async function authorizeWebRpc(args: Record<string, unknown>, userId: string) {
  const stringIds = (value: unknown) => typeof value === "string" ? [value] : [];
  const arrayIds = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

  await Promise.all([
    assertOwnedRows("lists", [
      ...stringIds(args.p_list_id),
      ...stringIds(args.p_target_list_id),
      ...arrayIds(args.p_list_ids),
    ], userId),
    assertOwnedRows("tasks", [
      ...stringIds(args.p_task_id),
      ...stringIds(args.p_generated_task_id),
      ...arrayIds(args.p_task_ids),
    ], userId),
    assertOwnedRows("subtasks", arrayIds(args.p_subtask_ids), userId),
    assertOwnedRows("task_recurrence_rules", stringIds(args.p_recurrence_rule_id), userId),
  ]);
}

const taskOrderCommands = new Set(["reorder_tasks", "move_task_to_position"]);

/**
 * A screen can be moments behind an agent or another device. Neighbours that
 * were completed, moved or deleted since are left out of the new order, so they
 * cannot block the drag. The dragged task itself is still checked in full.
 */
async function withoutStaleNeighbours(args: Record<string, unknown>, userId: string) {
  const ids = z.array(z.uuid()).parse(args.p_task_ids);
  if (!ids.length) return args;
  const { data, error } = await getRuntime().db.from("tasks").select("id")
    .eq("user_id", userId).eq("list_id", z.uuid().parse(args.p_target_list_id ?? args.p_list_id)).eq("is_completed", false).in("id", ids);
  if (error) throw error;
  const current = new Set((data ?? []).map((row) => String(row.id)));
  return { ...args, p_task_ids: ids.filter((id) => id === args.p_task_id || current.has(id)) };
}

export function createApiApp() {
const app = new Hono<Env>();
  app.use("*", secureHeaders());
  app.use("*", requestContext);
  app.onError((error, c) => errorResponse(c, error));
  app.route("/api/oauth", createOAuthApp());

  app.get("/api/health", (c) => c.json({ data: { status: "ok", service: "sticky-api", version: "1.0.0", time: new Date().toISOString() }, meta: { requestId: c.get("requestId") } }));

  app.get("/api/webhooks/google/oauth", async (c) => {
    const site = process.env.NEXT_PUBLIC_SITE_URL ?? new URL(c.req.url).origin;
    const refused = c.req.query("error");
    if (refused) {
      deleteCookie(c, googleOAuthCookie, { path: googleOAuthCookiePath });
      return c.redirect(`${site}/?settings=integrations&google=${refused === "access_denied" ? "cancelled" : "failed"}`);
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) throw new StickyDomainError("bad_request", "Google did not return the required OAuth values.", 400);
    let connected = true;
    try {
      await finishGoogleConnection(code, state, getCookie(c, googleOAuthCookie));
    } catch (error) {
      // A connection started in another browser is refused outright. Anything else
      // leaves a person on a blank page, so send them back to Sticky to try again.
      if (error instanceof StickyDomainError && error.status === 403) throw error;
      connected = false;
      console.error("Google connection failed", error instanceof Error ? error.message : "unknown error");
    }
    deleteCookie(c, googleOAuthCookie, { path: googleOAuthCookiePath });
    return c.redirect(`${site}/?settings=integrations&google=${connected ? "connected" : "failed"}`);
  });

  app.post("/api/workers/reminders/due", async (c) => {
    requireCron(c);
    return c.json({ data: await deliverDueReminders(), meta: { requestId: c.get("requestId") } });
  });

  app.post("/api/workers/outbox", async (c) => {
    requireCron(c);
    const { db } = getRuntime();
    const { data: events, error } = await db.from("outbox_events").select("*").in("status", ["pending", "retrying"])
      .lte("available_at", new Date().toISOString()).order("created_at").limit(100);
    if (error) throw error;
    let delivered = 0;
    for (const event of events ?? []) {
      try {
        await db.from("outbox_events").update({ status: "processing", attempt_count: event.attempt_count + 1 }).eq("id", event.id);
        await pushOutboxEvent(event);
        await db.from("outbox_events").update({ status: "delivered", processed_at: new Date().toISOString(), last_error: null }).eq("id", event.id);
        delivered += 1;
      } catch (eventError) {
        const terminal = event.attempt_count + 1 >= 8;
        await db.from("outbox_events").update({
          status: terminal ? "failed" : "retrying",
          available_at: new Date(Date.now() + Math.min(60, 2 ** event.attempt_count) * 60_000).toISOString(),
          last_error: eventError instanceof Error ? eventError.message : "Provider delivery failed",
        }).eq("id", event.id);
      }
    }
    return c.json({ data: { scanned: events?.length ?? 0, delivered }, meta: { requestId: c.get("requestId") } });
  });

  app.route("/api/mcp", createMcpApp());

  app.use("/api/v1/*", enforceOrigin, authenticate, agentRateLimit);

  app.get("/api/v1/workspace", async (c) => {
    const actor = c.get("actor");
    requireScope(actor, "tasks:read");
    const [lists, tasks, subtasks, reminders] = await Promise.all([
      getRuntime().repository.listLists(actor, true),
      getRuntime().repository.listTasks(actor, { includeCompleted: true }),
      getRuntime().repository.listSubtasks(actor),
      getRuntime().repository.listReminders(actor),
      recoverRemindersOnLoad(actor.userId),
    ]);
    return success(c, { lists, tasks, subtasks, reminders });
  });

  app.get("/api/v1/workspace/board", async (c) => {
    const actor = c.get("actor");
    requireScope(actor, "tasks:read");
    const requested = c.req.query("completedListIds")?.split(",").filter(Boolean) ?? [];
    const ids = z.array(z.string().uuid()).max(500).parse(requested);
    const [records] = await Promise.all([
      readWorkspaceRecords(getRuntime().db, actor.userId, ids),
      recoverRemindersOnLoad(actor.userId),
    ]);
    return success(c, records);
  });

  app.get("/api/v1/routine-occurrences", async c => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    const range = z.object({ from: z.iso.date(), through: z.iso.date() }).refine(value =>
      value.from <= value.through && Date.parse(value.through) - Date.parse(value.from) <= 93 * 86400000,
    "Choose a calendar range of at most 93 days.").parse(c.req.query());
    return success(c, { tasks: await getRuntime().repository.calendarOccurrences(actor, range.from, range.through) });
  });
  app.get("/api/v1/routines", async c => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { routines: await getRuntime().repository.listRoutines(actor) });
  });
  app.get("/api/v1/routines/:id/history", async c => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    const range = z.object({ from: z.iso.date(), through: z.iso.date() }).parse(c.req.query());
    return success(c, await getRuntime().repository.routineHistory(actor, z.uuid().parse(c.req.param("id")), range.from, range.through));
  });
  app.post("/api/v1/occurrences/:id/status", async c => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, z.object({ scheduledDate: z.iso.date(), status: z.enum(["completed", "not_completed", "skipped"]), version: z.int().positive() }));
    return mutate(c, body, async () => {
      const task = await getRuntime().repository.setOccurrenceStatus(actor, z.uuid().parse(c.req.param("id")), body.scheduledDate, body.status, body.version);
      return { task, reminder: await syncTaskReminder(actor, task.id) };
    });
  });

  const webCommandSchema = z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("table"),
      table: z.enum(["user_state", "user_preferences", "lists", "tasks", "subtasks", "task_recurrence_rules"]),
      action: z.enum(["insert", "update", "delete"]),
      payload: z.unknown().optional(),
      filters: z.array(z.object({ field: z.enum(["id", "user_id", "task_id", "list_id"]), value: z.union([z.string(), z.number(), z.boolean()]) })).max(4).default([]),
    }),
    z.object({
      kind: z.literal("rpc"),
      name: z.enum([
        "reorder_lists", "reorder_tasks", "reorder_subtasks", "move_task", "set_task_completed",
        "complete_task_with_recurrence", "undo_recurring_completion", "clear_completed_tasks", "advance_recurring_task",
        "delete_task_with_undo", "clear_completed_with_undo", "delete_list_with_undo", "restore_deleted", "move_task_to_position",
      ]),
      args: z.record(z.string(), z.unknown()),
    }),
  ]);

  app.post("/api/v1/web-command", async (c) => {
    const actor = c.get("actor");
    requireScope(actor, "tasks:write");
    if (actor.actorType !== "human" || !actor.accessToken) {
      throw new StickyDomainError("forbidden", "This compatibility endpoint is limited to the signed-in web app.", 403);
    }
    const body = await parseJson(c, webCommandSchema);
    return mutate(c, body, async () => {
      const db = getRuntime().db;
      if (body.kind === "rpc") {
        const undoable = undoCommands.has(body.name);
        const args = taskOrderCommands.has(body.name) ? await withoutStaleNeighbours(body.args, actor.userId) : body.args;
        if (!undoable) await authorizeWebRpc(args, actor.userId);
        const result = await db.rpc(body.name, {
          ...args,
          p_request_user_id: actor.userId,
        });
        if (result.error) throw databaseRefusal(result.error);
        await recordActivity({
          user_id: actor.userId,
          action: `web.${body.name}`,
          actor_type: "human",
          actor_id: actor.actorId,
          source: "web",
          request_id: actor.requestId,
          idempotency_key: actor.idempotencyKey,
          metadata: { args },
        });
        if (!undoable && typeof args.p_task_id === "string") await syncTaskReminder(actor, args.p_task_id);
        return { result: { data: result.data, error: null } };
      }

      validateWebCommandPayload(body.table, body.action, body.payload, actor.userId);
      if (body.action !== "insert" && body.filters.length === 0) {
        throw new StickyDomainError("validation_error", "Update and delete commands require a record filter.", 422);
      }
      let result: { data: unknown; error: { message: string; code?: string } | null };
      if (body.action === "insert") {
        const rows = (Array.isArray(body.payload) ? body.payload : [body.payload]) as Array<Record<string, unknown>>;
        const ownedRows = rows.map((row) => ({ ...row, user_id: actor.userId }));
        result = await db.from(body.table).insert(Array.isArray(body.payload) ? ownedRows : ownedRows[0]).select("*");
      } else if (body.action === "update") {
        let query = db.from(body.table).update(body.payload as Record<string, unknown>).eq("user_id", actor.userId);
        for (const filter of body.filters) query = query.eq(filter.field, filter.value);
        result = await query.select("*");
      } else {
        let query = db.from(body.table).delete().eq("user_id", actor.userId);
        for (const filter of body.filters) query = query.eq(filter.field, filter.value);
        result = await query.select("*");
      }
      if (result.error) throw databaseRefusal(result.error);
      const changedRows = Array.isArray(result.data) ? result.data as Array<Record<string, unknown>> : [];
      await recordWebCommand(actor, body.table, body.action, changedRows);
      if (body.table === "tasks" && body.action !== "delete") {
        for (const row of changedRows) await syncTaskReminder(actor, String(row.id));
      }
      // A new schedule can move the task's date, and its relative reminder with it.
      if (body.table === "task_recurrence_rules" && body.action !== "delete") {
        for (const row of changedRows) await syncTaskReminder(actor, String(row.task_id));
      }
      return { result: { data: result.data, error: null } };
    });
  });

  app.get("/api/v1/lists", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { lists: await getRuntime().repository.listLists(actor, c.req.query("archived") === "include") });
  });
  app.post("/api/v1/lists", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, createListSchema);
    return mutate(c, body, async () => ({ list: await getRuntime().repository.createList(actor, body) }));
  });
  app.patch("/api/v1/lists/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, updateListSchema);
    return mutate(c, body, async () => ({ list: await getRuntime().repository.updateList(actor, c.req.param("id"), body) }));
  });
  app.delete("/api/v1/lists/:id", async (c) => {
    const actor = c.get("actor");
    const body = await parseJson(c, z.object({ confirmation: destructiveConfirmationSchema }));
    requireDestructiveConfirmation(actor, body.confirmation, ["delete", c.req.param("id")]);
    return mutate(c, body, async () => { await getRuntime().repository.deleteList(actor, c.req.param("id")); return { deleted: true }; });
  });

  app.get("/api/v1/tasks", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { tasks: await getRuntime().repository.listTasks(actor, {
      listId: c.req.query("listId"), query: c.req.query("q"), includeCompleted: c.req.query("completed") === "include",
    }) });
  });
  app.get("/api/v1/tasks/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { task: await getRuntime().repository.getTask(actor, c.req.param("id")) });
  });
  app.post("/api/v1/tasks", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, createTaskSchema);
    return mutate(c, body, async () => {
      const task = await getRuntime().repository.createTask(actor, body);
      return { task, reminder: await syncTaskReminder(actor, task.id) };
    });
  });
  app.patch("/api/v1/tasks/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, updateTaskSchema);
    return mutate(c, body, async () => {
      const task = await getRuntime().repository.updateTask(actor, c.req.param("id"), body);
      return { task, reminder: await syncTaskReminder(actor, task.id) };
    });
  });
  app.post("/api/v1/tasks/:id/move", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, moveTaskSchema);
    return mutate(c, body, async () => ({ task: await getRuntime().repository.moveTask(actor, c.req.param("id"), body.targetListId, body.version) }));
  });
  app.post("/api/v1/tasks/:id/complete", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, completeTaskSchema);
    return mutate(c, body, async () => {
      const task = await getRuntime().repository.setTaskCompleted(actor, c.req.param("id"), true, body.version);
      return { task, reminder: await syncTaskReminder(actor, task.id) };
    });
  });
  app.post("/api/v1/tasks/:id/restore", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, completeTaskSchema);
    return mutate(c, body, async () => {
      const task = await getRuntime().repository.setTaskCompleted(actor, c.req.param("id"), false, body.version);
      return { task, reminder: await syncTaskReminder(actor, task.id) };
    });
  });
  app.delete("/api/v1/tasks/:id", async (c) => {
    const actor = c.get("actor");
    // For a repeating task, "occurrence" (the default) removes this day only;
    // "routine" stops it for good and keeps its past days.
    const body = await parseJson(c, z.object({ confirmation: destructiveConfirmationSchema, scope: deleteTaskScopeSchema.default("occurrence") }));
    requireDestructiveConfirmation(actor, body.confirmation, ["delete", c.req.param("id")]);
    return mutate(c, body, async () => ({ deleted: true, ...await getRuntime().repository.deleteTask(actor, c.req.param("id"), body.scope) }));
  });
  app.post("/api/v1/tasks/:id/subtasks", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, createSubtaskSchema);
    return mutate(c, body, async () => ({ subtask: await getRuntime().repository.createSubtask(actor, c.req.param("id"), body) }));
  });
  app.get("/api/v1/subtasks", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { subtasks: await getRuntime().repository.listSubtasks(actor, c.req.query("taskId"), c.req.query("completed") !== "exclude") });
  });
  app.get("/api/v1/subtasks/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { subtask: await getRuntime().repository.getSubtask(actor, c.req.param("id")) });
  });
  app.patch("/api/v1/subtasks/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, updateSubtaskSchema);
    return mutate(c, body, async () => ({ subtask: await getRuntime().repository.updateSubtask(actor, c.req.param("id"), body) }));
  });
  app.post("/api/v1/subtasks/:id/complete", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, completeTaskSchema);
    return mutate(c, body, async () => ({ subtask: await getRuntime().repository.setSubtaskCompleted(actor, c.req.param("id"), true, body.version) }));
  });
  app.post("/api/v1/subtasks/:id/restore", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, completeTaskSchema);
    return mutate(c, body, async () => ({ subtask: await getRuntime().repository.setSubtaskCompleted(actor, c.req.param("id"), false, body.version) }));
  });
  app.post("/api/v1/tasks/:id/subtasks/reorder", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const input = reorderSubtasksSchema.parse({ ...(await c.req.json()), taskId: c.req.param("id") });
    return mutate(c, input, async () => ({ subtasks: await getRuntime().repository.reorderSubtasks(actor, input.taskId, input.subtaskIds) }));
  });
  app.delete("/api/v1/subtasks/:id", async (c) => {
    const actor = c.get("actor");
    const body = await parseJson(c, z.object({ confirmation: destructiveConfirmationSchema }));
    requireDestructiveConfirmation(actor, body.confirmation, ["delete", c.req.param("id")]);
    return mutate(c, body, async () => { await getRuntime().repository.deleteSubtask(actor, c.req.param("id")); return { deleted: true }; });
  });

  app.get("/api/v1/calendars", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "calendar:read");
    return success(c, { calendars: await getRuntime().repository.listCalendars(actor, c.req.query("archived") === "include") });
  });
  app.get("/api/v1/calendar-events", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "calendar:read");
    const range = calendarRangeSchema.parse({ from: c.req.query("from"), to: c.req.query("to"), timezone: c.req.query("timezone") });
    return success(c, { events: await getRuntime().repository.listCalendarEvents(actor, range) });
  });
  app.get("/api/v1/calendar-events/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "calendar:read");
    return success(c, { event: await getRuntime().repository.getCalendarEvent(actor, c.req.param("id")) });
  });
  app.post("/api/v1/calendar-events", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "calendar:write");
    const body = await parseJson(c, createCalendarEventSchema);
    return mutate(c, body, async () => ({ event: await getRuntime().repository.createCalendarEvent(actor, body) }));
  });
  app.patch("/api/v1/calendar-events/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "calendar:write");
    const body = await parseJson(c, updateCalendarEventSchema);
    return mutate(c, body, async () => ({ event: await getRuntime().repository.updateCalendarEvent(actor, c.req.param("id"), body) }));
  });
  app.delete("/api/v1/calendar-events/:id", async (c) => {
    const actor = c.get("actor");
    const body = await parseJson(c, z.object({ confirmation: destructiveConfirmationSchema }));
    requireDestructiveConfirmation(actor, body.confirmation, ["delete", c.req.param("id")], "calendar:destructive");
    return mutate(c, body, async () => {
      await getRuntime().repository.deleteCalendarEvent(actor, c.req.param("id"));
      return { deleted: true };
    });
  });
  app.post("/api/v1/tasks/:id/time-block", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "calendar:write");
    const body = await parseJson(c, timeBlockTaskSchema);
    return mutate(c, body, async () => ({ event: await getRuntime().repository.timeBlockTask(actor, c.req.param("id"), body) }));
  });

  app.get("/api/v1/reminders", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, { reminders: await getRuntime().repository.listReminders(actor, c.req.query("taskId")) });
  });
  app.post("/api/v1/tasks/:id/reminders", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, createReminderSchema);
    return mutate(c, body, () => replaceTaskReminder(actor, c.req.param("id"), body));
  });
  app.post("/api/v1/reminders/:id/snooze", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, snoozeReminderSchema);
    return mutate(c, body, async () => {
      const reminder = await getRuntime().repository.snoozeReminder(actor, c.req.param("id"), body.version, body.remindAt);
      return { reminder, workflowRunId: await scheduleReminderWorkflow(reminder) };
    });
  });
  app.delete("/api/v1/reminders/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, z.object({}));
    return mutate(c, body, async () => {
      const reminder = (await getRuntime().repository.listReminders(actor))
        .find((item) => item.id === c.req.param("id"));
      await getRuntime().repository.deleteReminder(actor, c.req.param("id"));
      const fallback = reminder ? await syncTaskReminder(actor, reminder.taskId) : null;
      return { deleted: true, reminderId: c.req.param("id"), fallback };
    });
  });

  app.get("/api/v1/daily-agenda", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:read");
    return success(c, await getDailyAgendaSettings(actor.userId));
  });

  app.put("/api/v1/daily-agenda", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    if (actor.actorType !== "human" || !actor.accessToken) {
      throw new StickyDomainError("forbidden", "Change the daily agenda schedule from Sticky Settings.", 403);
    }
    const body = await parseJson(c, dailyAgendaSettingsSchema);
    return mutate(c, body, () => updateDailyAgendaSettings(actor.userId, body));
  });

  app.post("/api/v1/daily-agenda/test", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "tasks:write");
    const body = await parseJson(c, z.object({}));
    return mutate(c, body, () => sendDailyAgendaTest(actor));
  });

  app.get("/api/v1/integrations", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "integrations:read");
    const { data, error } = await getRuntime().db.from("integration_accounts").select("id,provider,provider_email,status,connected_at,last_error,updated_at").eq("user_id", actor.userId);
    if (error) throw error;
    return success(c, {
      integrations: data,
      capabilities: {
        googleTasks: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
        googleCalendar: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
        pokeDelivery: Boolean(process.env.POKE_API_KEY),
      },
    });
  });
  app.post("/api/v1/integrations/google/connect", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "integrations:write");
    if (actor.actorType !== "human" || !actor.accessToken) {
      throw new StickyDomainError("forbidden", "Only the signed-in web app can connect a Google account.", 403);
    }
    const browserNonce = randomBytes(32).toString("base64url");
    const authorizationUrl = googleAuthorizationUrl(actor, browserNonce);
    setCookie(c, googleOAuthCookie, browserNonce, {
      httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax",
      path: googleOAuthCookiePath, maxAge: 600,
    });
    c.header("Cache-Control", "no-store");
    return success(c, { authorizationUrl });
  });
  app.get("/api/v1/integrations/google/lists", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "integrations:read"); requireScope(actor, "google:read");
    return success(c, { lists: await listGoogleTaskLists(actor) });
  });
  app.get("/api/v1/integrations/google/calendars", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "integrations:read"); requireScope(actor, "google:read");
    return success(c, { calendars: await listGoogleCalendars(actor) });
  });
  app.post("/api/v1/integrations/google/sync-all", async (c) => {
    const actor = c.get("actor");
    if (actor.actorType !== "human" || !actor.accessToken) {
      throw new StickyDomainError("forbidden", "Only the signed-in Sticky owner can start a Google-to-Sticky sync.", 403);
    }
    requireScope(actor, "integrations:write");
    const body = await parseJson(c, googleBulkSyncConfirmationSchema);
    return mutate(c, body, async () => {
      const [taskLists, calendars] = await Promise.all([
        listGoogleTaskLists(actor),
        listGoogleCalendars(actor),
      ]);
      const selectedLists = await selectGoogleLists(actor, taskLists.flatMap((list) => list.id ? [list.id] : []));
      const selectedCalendars = await selectGoogleCalendars(actor, calendars.flatMap((calendar) => calendar.id ? [{
        externalCalendarId: calendar.id,
        name: calendar.name,
        syncDirection: "import_only" as const,
        isDefaultTarget: calendar.primary,
      }] : []));
      return {
        importedLists: selectedLists.selected,
        importedCalendars: selectedCalendars.selected,
        automaticBackgroundSync: false,
      };
    });
  });
  app.delete("/api/v1/integrations/google", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "integrations:write");
    if (actor.actorType !== "human" || !actor.accessToken) {
      throw new StickyDomainError("forbidden", "Only you can disconnect Google, from Sticky Settings.", 403);
    }
    return mutate(c, {}, async () => {
      const { error } = await getRuntime().db.from("integration_accounts").update({ status: "revoked", encrypted_credentials: null })
        .eq("user_id", actor.userId).in("provider", ["google_workspace", "google_tasks"]);
      if (error) throw error;
      return { disconnected: true, stickyDataPreserved: true };
    });
  });

  app.get("/api/v1/agent-activity", async c => {
    const actor = c.get("actor");
    if (actor.actorType !== "human") throw new StickyDomainError("forbidden", "Sign in to view connection activity.", 403);
    c.header("Cache-Control", "private, no-store");
    const credential = z.uuid().optional().parse(c.req.query("credential"));
    let query = getRuntime().db.from("task_activity")
      .select("id,created_at,action,credential_id,metadata,tasks(title),lists(name)")
      .eq("user_id", actor.userId).eq("actor_type", "agent")
      .eq("tasks.user_id", actor.userId).eq("lists.user_id", actor.userId)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(30);
    if (credential) query = query.eq("credential_id", credential);
    const { data, error } = await query;
    if (error) throw error;
    return success(c, { events: (data ?? []).map(row => {
      const task = row.tasks as unknown as { title: string } | null;
      const list = row.lists as unknown as { name: string } | null;
      return { id: row.id, at: row.created_at, action: row.action, credentialId: row.credential_id,
        subject: row.metadata?.subjectTitle ?? task?.title ?? list?.name ?? null };
    }) });
  });

  app.get("/api/v1/credentials", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "credentials:manage");
    const { data, error } = await getRuntime().db.from("api_credentials").select("id,name,provider,provider_user_id,token_prefix,scopes,last_used_at,expires_at,revoked_at,created_at").eq("user_id", actor.userId).order("created_at", { ascending: false });
    if (error) throw error;
    const ids = (data ?? []).filter(item => item.provider === "chatgpt_oauth").map(item => item.id);
    const grants = ids.length ? await getRuntime().db.from("oauth_grants").select("id,client_id").in("id", ids) : { data: [], error: null };
    if (grants.error) throw grants.error;
    return success(c, { credentials: (data ?? []).map(item => {
      const grant = grants.data?.find(grant => grant.id === item.id);
      return grant ? { ...item, oauth_client_id: grant.client_id, name: oauthConnectionName(grant.client_id) } : item;
    }) });
  });
  app.post("/api/v1/credentials", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "credentials:manage");
    const body = await parseJson(c, apiCredentialCreateSchema);
    const execution = await idempotent(actor, `${c.req.method}:${c.req.path}`, body, async () => {
      const id = crypto.randomUUID();
      const credential = createCredentialToken(id);
      const { error } = await getRuntime().db.from("api_credentials").insert({ id, user_id: actor.userId, name: body.name, provider: body.provider, provider_user_id: body.providerUserId, token_prefix: credential.tokenPrefix, token_hash: credential.tokenHash, scopes: body.scopes });
      if (error) throw error;
      return {
        id,
        token: credential.token,
        tokenPrefix: credential.tokenPrefix,
        scopes: body.scopes,
        mcpUrl: `${process.env.NEXT_PUBLIC_SITE_URL ?? new URL(c.req.url).origin}/api/mcp`,
      };
    }, { stored: ({ id, tokenPrefix, scopes }) => ({ id, tokenPrefix, scopes }) });
    // Sticky keeps only the key's hash, so a repeated request cannot show it again.
    if (execution.replayed) {
      throw new StickyDomainError("conflict", "This key was already created and is shown only once. Revoke it and create a new one if you did not save it.", 409, { credentialId: execution.value.id });
    }
    return success(c, execution.value);
  });
  app.delete("/api/v1/credentials/:id", async (c) => {
    const actor = c.get("actor"); requireScope(actor, "credentials:manage");
    return mutate(c, {}, async () => {
      const { error } = await getRuntime().db.from("api_credentials").update({ revoked_at: new Date().toISOString() }).eq("id", c.req.param("id")).eq("user_id", actor.userId);
      if (error) throw error;
      return { revoked: true };
    });
  });

  return app;
}

export type StickyApiApp = ReturnType<typeof createApiApp>;
