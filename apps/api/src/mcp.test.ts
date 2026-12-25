import { afterEach, describe, expect, it } from "vitest";
import { createMcpApp, moveListId, moveSubtaskId, moveTaskId, resolveMcpIdempotencyKey } from "./mcp";
import { POKE_MANUAL_CAPABILITIES } from "./poke-capabilities";
import { hashCredential, setRuntimeForTests } from "./runtime";
import { pushOutboxEvent } from "./services/google";

function setAgentCredentialRuntime(provider: "codex" | "littlebird" | "poke" | "chatgpt_oauth" = "littlebird", google = ["google:read", "google:write", "google:destructive"]) {
  const credentialId = "4d1cc3fa-546d-4618-8c6f-2191f29e0fc9";
  const secret = "test-secret";
  const pokeUserId = "de01e3f2-ce70-4377-ab25-7c6a6e91e83a";
  const credential = {
    id: credentialId,
    user_id: "d55e5980-ceb7-4bdf-ac92-1a9a873875a7",
    provider,
    provider_user_id: provider === "poke" ? pokeUserId : null,
    token_hash: hashCredential(secret),
    scopes: ["tasks:read", "tasks:write", "tasks:destructive", "calendar:read", "calendar:write", "calendar:destructive", ...google],
    expires_at: null,
  };
  const query = {
    select: () => query,
    update: () => query,
    eq: () => query,
    is: () => query,
    maybeSingle: async () => ({ data: credential, error: null }),
  };
  setRuntimeForTests({ db: { from: () => query } as never, repository: {} as never });
  return { credentialId, secret, pokeUserId };
}

describe("Sticky MCP source isolation", () => {
  afterEach(() => setRuntimeForTests(undefined));


  it.each(["codex", "poke"] as const)("publishes explicit action metadata and sequencing guidance for %s", async (provider) => {
    const { credentialId, secret, pokeUserId } = setAgentCredentialRuntime(provider);
    const request = async (method: string, params: object) => {
      const response = await createMcpApp().request("http://localhost/", {
        method: "POST",
        headers: { Authorization: `Bearer stk_${credentialId}_${secret}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json", Host: "localhost", ...(provider === "poke" ? { "X-Poke-User-Id": pokeUserId } : {}) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const body = await request("tools/list", {});
    const tools = new Map<string, { annotations: Record<string, boolean>; description: string }>(body.result.tools.map((tool: { name: string }) => [tool.name, tool]));
    for (const tool of tools.values()) {
      for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) expect(typeof tool.annotations?.[hint]).toBe("boolean");
    }
    expect(tools.get("list_tasks")?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(tools.get("create_list")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(tools.get("update_task")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.get("delete_task")?.annotations.destructiveHint).toBe(true);
    expect(tools.get("send_daily_agenda_test")?.annotations.openWorldHint).toBe(true);
    if (provider === "codex") {
      // Calendar creation can send invitations; it is not always an additive private write.
      expect(tools.get("create_google_calendar_event")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    }
    expect(tools.get("move_google_tasks_to_sticky")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    for (const name of ["update_task", "complete_task"]) expect(tools.get(name)?.description).toContain("sequentially");
    const initialized = await request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "metadata-test", version: "1" } });
    expect(initialized.result.instructions).toContain("same task sequentially");
    expect(initialized.result.instructions).toContain("returned version");
    expect(initialized.result.instructions).toContain("Independent tasks");
  });

  async function describeServer(provider: "codex" | "poke", google?: string[]) {
    const { credentialId, secret, pokeUserId } = setAgentCredentialRuntime(provider, google);
    const request = async (method: string, params: object) => (await createMcpApp().request("http://localhost/", {
      method: "POST",
      headers: { Authorization: `Bearer stk_${credentialId}_${secret}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json", Host: "localhost", ...(provider === "poke" ? { "X-Poke-User-Id": pokeUserId } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })).json();
    const listed = await request("tools/list", {});
    const initialized = await request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    return {
      tools: new Map<string, { description: string }>(listed.result.tools.map((tool: { name: string }) => [tool.name, tool])),
      instructions: initialized.result.instructions as string,
      request,
    };
  }

  it("shows Google tools only at the level the owner turned on", async () => {
    const googleTools = async (scopes: string[]) => [...(await describeServer("codex", scopes)).tools.keys()].filter((name) => name.includes("google"));
    expect(await googleTools([])).toEqual([]);
    expect((await googleTools(["google:read"])).sort()).toEqual([
      "copy_google_tasks_to_sticky", "list_google_calendar_events", "list_google_calendars", "list_google_task_lists", "list_google_tasks", "preview_google_tasks_to_sticky",
    ]);
    const writable = await googleTools(["google:read", "google:write"]);
    expect(writable).toContain("create_google_task");
    expect(writable.filter((name) => name.startsWith("delete_") || name.startsWith("move_"))).toEqual([]);
    expect((await describeServer("codex", [])).instructions).toContain("no Google access");
    expect([...(await describeServer("poke", [])).tools.keys()].some((name) => name.includes("google"))).toBe(false);
  });

  it.each(["codex", "poke"] as const)("tells %s the truth about reminders, repeating tasks, and deletion", async (provider) => {
    const { tools, instructions, request } = await describeServer(provider);
    expect(tools.has("undo_recurring_completion")).toBe(false);
    expect(tools.has("advance_recurring_tasks")).toBe(false);
    const everything = `${instructions} ${[...tools.values()].map((tool) => tool.description).join(" ")}`;
    expect(everything).not.toMatch(/automatically gets one Poke reminder|creates? its next occurrence|catch up|three-bucket/i);
    expect(instructions).toContain("finishes only that dated day");
    expect(instructions).toContain("Reminders are never automatic");
    expect(tools.get("create_task")?.description).toContain("A due time never creates a reminder");
    expect(tools.get("delete_task")?.description).toContain("scope=occurrence (the default) removes only this dated day");
    expect(tools.get("delete_task")?.description).toContain("scope=routine stops it for good");
    const invalid = await request("tools/call", { name: "create_task", arguments: { listId: "d55e5980-ceb7-4bdf-ac92-1a9a873875a7", title: "Bad zone", timezone: "Mars/Olympus" } });
    expect(JSON.stringify(invalid)).toContain("valid IANA timezone");
  });

  it("advertises OAuth discovery when no credential is supplied", async () => {
    const response = await createMcpApp().request("http://localhost/", { method: "POST", headers: { Host: "localhost" } });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
  });

  it.each(["codex", "chatgpt_oauth"] as const)("gives %s the full Sticky and live Google tool sets", async (provider) => {
    const { credentialId, secret } = setAgentCredentialRuntime(provider);

    const response = await createMcpApp().request("http://localhost/", {
      method: "POST",
      headers: {
        Authorization: `Bearer stk_${credentialId}_${secret}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        Host: "localhost",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });

    expect(response.status).toBe(200);
    const body = await response.json() as { result: { tools: Array<{ name: string; description: string; inputSchema: { required?: string[] } }> } };
    const tools = new Map(body.result.tools.map((tool) => [tool.name, tool]));
    expect(tools.has("list_tasks")).toBe(true);
    expect(tools.has("list_subtasks")).toBe(true);
    expect(tools.has("add_subtask")).toBe(true);
    expect(tools.has("update_subtask")).toBe(true);
    expect(tools.has("complete_subtask")).toBe(true);
    expect(tools.has("restore_subtask")).toBe(true);
    expect(tools.has("move_subtask")).toBe(true);
    expect(tools.has("reorder_subtasks")).toBe(true);
    expect(tools.has("delete_subtask")).toBe(true);
    expect(tools.has("list_task_recurrences")).toBe(true);
    expect(tools.has("create_recurring_task")).toBe(true);
    expect(tools.has("make_task_recurring")).toBe(true);
    expect(tools.has("set_task_recurrence")).toBe(true);
    expect(tools.has("set_task_recurrence_paused")).toBe(true);
    expect(tools.has("remove_task_recurrence")).toBe(true);
    expect(tools.get("create_task")?.description).toContain("recurrence");
    expect(tools.get("complete_task")?.description).toContain("exactly one dated occurrence");
    expect(tools.get("add_subtask")?.description).toContain("never claim the integration cannot create subtasks");
    expect(tools.get("add_subtask")?.description).toContain("An undated subtask clears the parent due date");
    expect(tools.get("update_subtask")?.description).toContain("does not invent a parent date");
    expect(tools.get("update_task")?.description).toContain("only when every subtask is dated");
    expect(tools.get("create_task")?.description).toContain("all of its Sticky subtasks");
    expect(tools.has("move_list")).toBe(true);
    expect(tools.has("reorder_lists")).toBe(true);
    expect(tools.get("delete_list")?.description).toContain("every Sticky task");
    expect(tools.get("delete_list")?.description).toContain("never deletes a Google Tasks list");
    expect(tools.has("create_calendar_event")).toBe(true);
    expect(tools.has("get_daily_agenda_preview")).toBe(true);
    expect(tools.has("delete_reminder")).toBe(true);
    expect(tools.get("schedule_reminder")?.description).toContain("reminders are never automatic");
    expect(tools.get("schedule_reminder")?.description).toContain("relativeMinutes=0");
    expect(tools.get("schedule_reminder")?.inputSchema.required).not.toContain("channels");
    expect(tools.get("get_daily_agenda_preview")?.description).toContain("every active task and subtask without a due date");
    expect(tools.get("list_google_tasks")?.description).toContain("without copying them into Sticky");
    expect(tools.get("create_google_task")?.description).toContain("never creates a Sticky task");
    expect(tools.get("create_google_task_list")?.description).toContain("never creates a Sticky list");
    expect(tools.get("delete_google_task_list")?.description).toContain("never touches Sticky");
    expect(tools.get("list_google_calendar_events")?.description).toContain("does not create Sticky Calendar events");
    expect(tools.get("create_google_calendar_event")?.description).toContain("never creates a Sticky Calendar event");
    expect(tools.get("complete_google_task")?.description).toContain("never changes or creates a Sticky task");
    expect(tools.has("restore_google_task")).toBe(true);
    expect(tools.has("preview_google_tasks_to_sticky")).toBe(true);
    expect(tools.has("copy_google_tasks_to_sticky")).toBe(true);
    expect(tools.has("move_google_tasks_to_sticky")).toBe(true);
    expect(tools.get("complete_task")?.inputSchema.required).toContain("taskId");
    expect(tools.get("complete_task")?.inputSchema.required).not.toContain("version");
  });

  it("gives Poke Sticky tools and the guarded bridge without overlapping routine Google tools", async () => {
    const { credentialId, secret, pokeUserId } = setAgentCredentialRuntime("poke");

    const response = await createMcpApp().request("http://localhost/", {
      method: "POST",
      headers: {
        Authorization: `Bearer stk_${credentialId}_${secret}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        Host: "localhost",
        "X-Poke-User-Id": pokeUserId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });

    expect(response.status).toBe(200);
    const body = await response.json() as { result: { tools: Array<{ name: string; description: string; inputSchema: { required?: string[] } }> } };
    const tools = new Map(body.result.tools.map((tool) => [tool.name, tool]));
    const requiredParityTools = new Set(POKE_MANUAL_CAPABILITIES.flatMap((capability) => capability.tools));
    expect([...requiredParityTools].filter((tool) => !tools.has(tool))).toEqual([]);
    expect(tools.has("list_tasks")).toBe(true);
    expect(tools.has("create_task")).toBe(true);
    expect(tools.has("list_subtasks")).toBe(true);
    expect(tools.has("add_subtask")).toBe(true);
    expect(tools.has("update_subtask")).toBe(true);
    expect(tools.has("complete_subtask")).toBe(true);
    expect(tools.has("restore_subtask")).toBe(true);
    expect(tools.has("move_subtask")).toBe(true);
    expect(tools.has("reorder_subtasks")).toBe(true);
    expect(tools.has("delete_subtask")).toBe(true);
    expect(tools.has("list_task_recurrences")).toBe(true);
    expect(tools.has("create_recurring_task")).toBe(true);
    expect(tools.get("create_recurring_task")?.description).toContain("Always use this tool");
    expect(tools.get("create_recurring_task")?.inputSchema.required).toEqual(expect.arrayContaining([
      "listId", "title", "frequency", "startsOn",
    ]));
    expect(tools.get("create_recurring_task")?.inputSchema.required).not.toContain("schedule");
    expect(tools.has("make_task_recurring")).toBe(true);
    expect(tools.has("set_task_recurrence")).toBe(true);
    expect(tools.has("set_task_recurrence_paused")).toBe(true);
    expect(tools.has("remove_task_recurrence")).toBe(true);
    expect(tools.get("create_task")?.description).toContain("Never substitute a reminder for recurrence");
    expect(tools.get("complete_task")?.description).toContain("exactly one dated occurrence");
    expect(tools.has("move_list")).toBe(true);
    expect(tools.has("reorder_lists")).toBe(true);
    expect(tools.has("delete_list")).toBe(true);
    expect(tools.has("list_calendar_events")).toBe(true);
    expect(tools.has("get_daily_agenda_preview")).toBe(true);
    expect(tools.has("delete_reminder")).toBe(true);
    expect(tools.get("schedule_reminder")?.description).toContain("reminders are never automatic");
    expect(tools.get("schedule_reminder")?.description).toContain("relativeMinutes=0");
    expect(tools.get("schedule_reminder")?.inputSchema.required).not.toContain("channels");
    expect(tools.get("get_daily_agenda_preview")?.description).toContain("Relay the returned message exactly");
    expect(tools.get("update_daily_agenda_settings")?.description).toContain("do not create a separate reminder");
    expect(tools.has("preview_google_tasks_to_sticky")).toBe(true);
    expect(tools.has("copy_google_tasks_to_sticky")).toBe(true);
    expect(tools.has("move_google_tasks_to_sticky")).toBe(true);
    expect(tools.has("list_google_tasks")).toBe(false);
    expect(tools.has("create_google_task")).toBe(false);
    expect(tools.has("complete_google_task")).toBe(false);
    expect(tools.has("list_google_calendar_events")).toBe(false);
    expect(tools.has("create_google_calendar_event")).toBe(false);
    expect(tools.get("update_task")?.inputSchema.required).not.toContain("version");
    expect(tools.get("move_task")?.inputSchema.required).not.toContain("version");
    expect(tools.get("update_calendar_event")?.inputSchema.required).not.toContain("version");
    expect(tools.get("archive_list")?.inputSchema.required).not.toContain("version");
  });

  it("returns 405 for the optional GET stream instead of timing out on Vercel", async () => {
    const { credentialId, secret, pokeUserId } = setAgentCredentialRuntime("poke");
    const response = await createMcpApp().request("http://localhost/", {
      method: "GET",
      headers: {
        Authorization: `Bearer stk_${credentialId}_${secret}`,
        Accept: "text/event-stream",
        Host: "localhost",
        "X-Poke-User-Id": pokeUserId,
      },
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("does not reuse a JSON-RPC id as an idempotency key across HTTP requests", () => {
    const credentialId = "4d1cc3fa-546d-4618-8c6f-2191f29e0fc9";
    const first = resolveMcpIdempotencyKey(null, credentialId, "http-request-1");
    const second = resolveMcpIdempotencyKey(null, credentialId, "http-request-2");

    expect(first).toBe(`mcp:${credentialId}:http-request-1`);
    expect(second).toBe(`mcp:${credentialId}:http-request-2`);
    expect(second).not.toBe(first);
  });

  it("preserves a client-provided idempotency key for explicit mutation retries", () => {
    expect(resolveMcpIdempotencyKey(
      "poke-retry-42",
      "4d1cc3fa-546d-4618-8c6f-2191f29e0fc9",
      "http-request-2",
    )).toBe("poke-retry-42");
  });

  it("moves a Sticky list immediately before or after another list", () => {
    const original = ["jobs", "internships", "next-three", "software"];
    expect(moveListId(original, "jobs", "internships", "before")).toEqual(original);
    expect(moveListId(original, "jobs", "internships", "after")).toEqual(["internships", "jobs", "next-three", "software"]);
    expect(moveListId(original, "software", "internships", "before")).toEqual(["jobs", "software", "internships", "next-three"]);
  });

  it("moves a Sticky subtask immediately before or after another subtask", () => {
    const original = ["research", "prototype", "ship", "review"];
    expect(moveSubtaskId(original, "ship", "research", "before")).toEqual([
      "ship", "research", "prototype", "review",
    ]);
    expect(moveSubtaskId(original, "research", "ship", "after")).toEqual([
      "prototype", "ship", "research", "review",
    ]);
  });

  it("moves a Sticky task immediately before or after another active task", () => {
    const original = ["first", "second", "third", "fourth"];
    expect(moveTaskId(original, "third", "first", "before")).toEqual(["third", "first", "second", "fourth"]);
    expect(moveTaskId(original, "first", "third", "after")).toEqual(["second", "third", "first", "fourth"]);
  });

  it("rejects invalid Sticky task moves", () => {
    expect(() => moveTaskId(["one", "two"], "one", "one", "before")).toThrow("different Sticky tasks");
    expect(() => moveTaskId(["one", "two"], "missing", "two", "after")).toThrow("not found in the list");
  });

  it("rejects invalid Sticky subtask moves", () => {
    expect(() => moveSubtaskId(["one", "two"], "one", "one", "before")).toThrow("different Sticky subtasks");
    expect(() => moveSubtaskId(["one", "two"], "missing", "two", "after")).toThrow("not found under the parent task");
  });

  it("rejects ambiguous or unknown Sticky list moves", () => {
    expect(() => moveListId(["jobs", "internships"], "jobs", "jobs", "before")).toThrow("different Sticky lists");
    expect(() => moveListId(["jobs", "internships"], "missing", "jobs", "before")).toThrow("not found");
  });

  it("keeps the legacy Google mirror pipeline inert by default", async () => {
    const previous = process.env.GOOGLE_SYNC_ENABLED;
    delete process.env.GOOGLE_SYNC_ENABLED;
    try {
      await expect(pushOutboxEvent({ aggregate_type: "task", event_type: "task.created" })).resolves.toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_SYNC_ENABLED;
      else process.env.GOOGLE_SYNC_ENABLED = previous;
    }
  });
});
