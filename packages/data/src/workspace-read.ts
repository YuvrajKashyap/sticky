import type { StickySupabaseClient } from "./client";
import type { DataRow } from "./mappers";
import { readAllPages } from "./pagination";

export type WorkspaceRecords = {
  lists: DataRow[]; tasks: DataRow[]; subtasks: DataRow[]; recurrenceRules: DataRow[]; pausedRoutines: DataRow[];
  preferences: DataRow | null; userState: DataRow | null;
  history: { completedCounts: Record<string, number>; loadedCounts: Record<string, number>; loadedListIds: string[] };
};

export async function readWorkspaceRecords(db: StickySupabaseClient, userId: string, completedListIds: string[] = []): Promise<WorkspaceRecords> {
  const reconciled = await db.rpc("reconcile_my_routines", { p_request_user_id: userId });
  if (reconciled.error) throw new Error(reconciled.error.message);
  const [listResult, preferencesResult, stateResult, activeResult, openChildrenResult] = await Promise.all([
    readAllPages<DataRow>((from, to) => db.from("lists").select("*").eq("user_id", userId).order("sort_order").order("id").range(from, to)),
    db.from("user_preferences").select("*").eq("user_id", userId).maybeSingle(),
    db.from("user_state").select("selected_list_id,search_query").eq("user_id", userId).maybeSingle(),
    readAllPages<DataRow>((from, to) => db.from("tasks").select("*").eq("user_id", userId).eq("is_completed", false).or("routine_id.is.null,occurrence_status.eq.pending").order("id").range(from, to)),
    readAllPages<DataRow>((from, to) => db.from("subtasks").select("task_id").eq("user_id", userId).eq("is_completed", false).order("id").range(from, to)),
  ]);
  for (const result of [listResult, preferencesResult, stateResult, activeResult, openChildrenResult]) {
    if (result.error) throw new Error(result.error.message);
  }
  const lists = listResult.data ?? [];
  const preferences = preferencesResult.data as DataRow | null;
  const userState = stateResult.data as DataRow | null;
  const openPiles = (preferences?.completed_open_by_list ?? {}) as Record<string, boolean>;
  const requested = new Set(completedListIds);
  const searchActive = Boolean(String(userState?.search_query ?? "").trim());
  const loadedListIds = lists.map((list) => String(list.id)).filter((id) => requested.has(id) || openPiles[id] || searchActive);
  const [counts, completed] = await Promise.all([
    Promise.all(lists.map(async (list) => {
      const { count, error } = await db.from("tasks").select("id", { count: "exact", head: true })
        .eq("user_id", userId).eq("list_id", String(list.id)).eq("is_completed", true);
      if (error) throw new Error(error.message);
      return [String(list.id), count ?? 0] as const;
    })),
    Promise.all(loadedListIds.map(async (id) => {
      const { data, error } = await readAllPages<DataRow>((from, to) => db.from("tasks").select("*")
        .eq("user_id", userId).eq("list_id", id).eq("is_completed", true).order("id").range(from, to));
      if (error) throw new Error(error.message);
      return data ?? [];
    })),
  ]);
  // An unfinished child stays actionable even if its parent is in a closed
  // completed pile. Fetch just those missing parents, not the entire history.
  const loadedTaskIds = new Set([...(activeResult.data ?? []), ...completed.flat()].map(task => String(task.id)));
  const missingParentIds = [...new Set((openChildrenResult.data ?? []).map(child => String(child.task_id)))].filter(id => !loadedTaskIds.has(id));
  const contextParents: DataRow[] = [];
  for (let offset = 0; offset < missingParentIds.length; offset += 100) {
    const ids = missingParentIds.slice(offset, offset + 100);
    const result = await readAllPages<DataRow>((from, to) => db.from("tasks").select("*").eq("user_id", userId).in("id", ids).order("id").range(from, to));
    if (result.error) throw new Error(result.error.message);
    contextParents.push(...(result.data ?? []));
  }
  // A completion can commit between these reads. Keep the later row once.
  const tasks = [...new Map([...(activeResult.data ?? []), ...completed.flat(), ...contextParents].map((task) => [String(task.id), task])).values()];
  const subtasks: DataRow[] = [];
  const rules = await readAllPages<DataRow>((from, to) => db.from("task_recurrence_rules").select("*").eq("user_id", userId).order("id").range(from, to));
  if (rules.error) throw new Error(rules.error.message);
  const recurrenceRules = rules.data ?? [];
  // A paused routine has no dated task on the board, so its name and list come
  // from the template that will create the next one.
  const pausedRules = new Map(recurrenceRules.filter(rule => rule.paused).map(rule => [String(rule.id), rule]));
  const pausedRoutines: DataRow[] = [];
  if (pausedRules.size) {
    const templates = await readAllPages<DataRow>((from, to) => db.from("routine_templates").select("id,list_id,template").eq("user_id", userId).eq("retired", false).order("id").range(from, to));
    if (templates.error) throw new Error(templates.error.message);
    for (const row of templates.data ?? []) {
      const rule = pausedRules.get(String(row.id));
      const template = row.template as { title: string; color: string };
      if (rule) pausedRoutines.push({ id: row.id, list_id: row.list_id, title: template.title, color: template.color, frequency: rule.frequency, updated_at: rule.updated_at });
    }
  }
  // Bound IN filters as well as result pages; a large workspace must not exceed
  // URL limits when loading the children of its active tasks.
  for (let offset = 0; offset < tasks.length; offset += 100) {
    const ids = tasks.slice(offset, offset + 100).map((task) => String(task.id));
    const results = await Promise.all(["subtasks"].map((table) =>
      readAllPages<DataRow>((from, to) => db.from(table).select("*").eq("user_id", userId).in("task_id", ids).order("id").range(from, to)),
    ));
    for (const result of results) if (result.error) throw new Error(result.error.message);
    subtasks.push(...(results[0].data ?? []));
  }
  return {
    lists, tasks, subtasks, recurrenceRules, pausedRoutines, preferences, userState,
    history: {
      completedCounts: Object.fromEntries(counts),
      loadedCounts: Object.fromEntries(lists.map(list => [String(list.id), tasks.filter(task => task.list_id === list.id && task.is_completed).length])),
      loadedListIds,
    },
  };
}
