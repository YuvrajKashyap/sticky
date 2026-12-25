import { nextDailyAgendaOccurrence } from "@sticky/domain";
import { readAllPages } from "@sticky/data";
import { getRuntime } from "../runtime";
import { claimDelivery, pokeNotificationInstruction, sendPokeMessage } from "./notifications";

const MAX_ITEMS_PER_SECTION = 50;

type AgendaTask = {
  id: string;
  listId: string;
  listName: string;
  title: string;
  dueTime: string | null;
  dueDate: string | null;
  sortOrder: number;
};

type AgendaSubtask = {
  id: string;
  listId: string;
  listName: string;
  parentTaskId: string;
  parentTitle: string;
  title: string;
  dueDate: string | null;
  sortOrder: number;
};

type UpcomingAgendaItem = {
  kind: "task" | "subtask";
  id: string;
  listId: string;
  listName: string;
  title: string;
  parentTitle: string | null;
  dueDate: string;
  dueTime: string | null;
  sortOrder: number;
};

export type DailyAgendaItems = {
  dueTasks: AgendaTask[];
  dueSubtasks: AgendaSubtask[];
  overdueTasks: AgendaTask[];
  overdueSubtasks: AgendaSubtask[];
  upcomingItems: UpcomingAgendaItem[];
  undatedTasks: AgendaTask[];
  undatedSubtasks: AgendaSubtask[];
};

type DailyAgendaDeliveryInput = {
  date: string;
  timezone: string;
  scheduleVersion?: number;
  test?: boolean;
  deliveryKey?: string;
};

function cleanLine(value: unknown) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function dateLabel(date: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

function timeLabel(time: string | null) {
  if (!time) return "";
  const [hour, minute] = time.split(":").map(Number);
  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return ` at ${displayHour}:${String(minute).padStart(2, "0")} ${suffix}`;
}

function upcomingDateLabel(date: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

function compareAgendaItems(
  first: { listId: string; sortOrder: number; title: string },
  second: { listId: string; sortOrder: number; title: string },
  listOrder: Map<string, number>,
) {
  return (listOrder.get(first.listId) ?? 0) - (listOrder.get(second.listId) ?? 0)
    || first.sortOrder - second.sortOrder
    || first.title.localeCompare(second.title);
}

function compareUpcomingItems(
  first: UpcomingAgendaItem,
  second: UpcomingAgendaItem,
  listOrder: Map<string, number>,
) {
  return first.dueDate.localeCompare(second.dueDate)
    || (first.dueTime ?? "99:99").localeCompare(second.dueTime ?? "99:99")
    || compareAgendaItems(first, second, listOrder);
}

export function buildDailyAgendaMessage(
  date: string,
  timezone: string,
  items: DailyAgendaItems,
  options: { test?: boolean; siteUrl?: string } = {},
) {
  const dueCount = items.dueTasks.length + items.dueSubtasks.length;
  const lines = [
    options.test ? "TEST - Sticky daily agenda" : "Good morning - here is your Sticky agenda",
    `${dateLabel(date)} · ${timezone}`,
    "",
    `TODAY'S TASKS (${dueCount})`,
  ];

  if (dueCount === 0) {
    lines.push("Nothing is due today.");
  } else {
    const dueLines = [
      ...items.dueTasks.map((task) => `• ${cleanLine(task.listName)} - ${cleanLine(task.title)}${timeLabel(task.dueTime)}`),
      ...items.dueSubtasks.map((subtask) => `• ${cleanLine(subtask.listName)} - ${cleanLine(subtask.parentTitle)}\n  ↳ ${cleanLine(subtask.title)}`),
    ];
    lines.push(...dueLines.slice(0, MAX_ITEMS_PER_SECTION));
    if (dueLines.length > MAX_ITEMS_PER_SECTION) {
      lines.push(`+ ${dueLines.length - MAX_ITEMS_PER_SECTION} more due item${dueLines.length - MAX_ITEMS_PER_SECTION === 1 ? "" : "s"} in Sticky`);
    }
  }

  const overdueLines = [
    ...items.overdueTasks.map((task) => ({ date: task.dueDate!, line: `• ${upcomingDateLabel(task.dueDate!)} · ${cleanLine(task.listName)} - ${cleanLine(task.title)}${timeLabel(task.dueTime)}` })),
    ...items.overdueSubtasks.map((subtask) => ({ date: subtask.dueDate!, line: `• ${upcomingDateLabel(subtask.dueDate!)} · ${cleanLine(subtask.listName)} - ${cleanLine(subtask.parentTitle)}\n  ↳ ${cleanLine(subtask.title)}` })),
  ].sort((first, second) => first.date.localeCompare(second.date)).map((item) => item.line);
  lines.push("", `OVERDUE (${overdueLines.length})`);
  if (overdueLines.length === 0) {
    lines.push("Nothing is overdue.");
  } else {
    lines.push(...overdueLines.slice(0, MAX_ITEMS_PER_SECTION));
    const hidden = overdueLines.length - MAX_ITEMS_PER_SECTION;
    if (hidden > 0) lines.push(`+ ${hidden} more overdue item${hidden === 1 ? "" : "s"} in Sticky`);
  }

  const undatedCount = items.undatedTasks.length + items.undatedSubtasks.length;
  lines.push("", `ACTIVE WITHOUT A DUE DATE (${undatedCount})`);
  if (undatedCount === 0) {
    lines.push("No active undated tasks.");
  } else {
    const listIds = [...new Set([
      ...items.undatedTasks.map((task) => task.listId),
      ...items.undatedSubtasks.map((subtask) => subtask.listId),
    ])];
    let renderedCount = 0;
    for (const listId of listIds) {
      if (renderedCount >= MAX_ITEMS_PER_SECTION) break;
      const listTasks = items.undatedTasks.filter((task) => task.listId === listId);
      const listSubtasks = items.undatedSubtasks.filter((subtask) => subtask.listId === listId);
      const listName = listTasks[0]?.listName ?? listSubtasks[0]?.listName ?? "List";
      lines.push(cleanLine(listName));
      for (const task of listTasks) {
        if (renderedCount >= MAX_ITEMS_PER_SECTION) break;
        lines.push(`• ${cleanLine(task.title)}`);
        renderedCount += 1;
      }
      for (const subtask of listSubtasks) {
        if (renderedCount >= MAX_ITEMS_PER_SECTION) break;
        lines.push(`• ${cleanLine(subtask.parentTitle)}\n  ↳ ${cleanLine(subtask.title)}`);
        renderedCount += 1;
      }
    }
    if (undatedCount > MAX_ITEMS_PER_SECTION) {
      const remaining = undatedCount - MAX_ITEMS_PER_SECTION;
      lines.push(`+ ${remaining} more active item${remaining === 1 ? "" : "s"} in Sticky`);
    }
  }

  const upcomingItems = items.upcomingItems.slice(0, 3);
  lines.push("", `TOP 3 UPCOMING (${upcomingItems.length})`);
  if (upcomingItems.length === 0) {
    lines.push("No upcoming dated tasks.");
  } else {
    for (const item of upcomingItems) {
      const prefix = `• ${upcomingDateLabel(item.dueDate)} · ${cleanLine(item.listName)} - `;
      if (item.kind === "subtask") {
        lines.push(`${prefix}${cleanLine(item.parentTitle)}\n  ↳ ${cleanLine(item.title)}`);
      } else {
        lines.push(`${prefix}${cleanLine(item.title)}${timeLabel(item.dueTime)}`);
      }
    }
  }

  lines.push("", `Open Sticky: ${(options.siteUrl ?? process.env.NEXT_PUBLIC_SITE_URL ?? "https://sticky.yuvrajkashyap.com").replace(/\/$/, "")}/?view=today`);
  return lines.join("\n");
}

export function selectDailyAgendaItems(
  date: string,
  lists: Array<Record<string, unknown>>,
  tasks: Array<Record<string, unknown>>,
  subtasks: Array<Record<string, unknown>>,
): DailyAgendaItems {
  const listNames = new Map(lists.map((list) => [String(list.id), cleanLine(list.name)]));
  const listOrder = new Map(lists.map((list, index) => [String(list.id), Number(list.sort_order ?? index)]));
  // A routine's missed or paused days are history, not work left to do.
  const activeTasks = tasks.filter((task) => listNames.has(String(task.list_id))
    && (task.routine_id == null || task.occurrence_status === "pending"));
  const tasksById = new Map(activeTasks.map((task) => [String(task.id), task]));
  const mapTask = (task: Record<string, unknown>): AgendaTask => ({
    id: String(task.id),
    listId: String(task.list_id),
    listName: listNames.get(String(task.list_id)) ?? "List",
    title: cleanLine(task.title),
    dueTime: task.due_time ? String(task.due_time) : null,
    dueDate: task.due_date ? String(task.due_date) : null,
    sortOrder: Number(task.sort_order ?? 0),
  });

  const dueTasks = activeTasks
    .filter((task) => task.due_date === date)
    .map((task) => mapTask(task))
    .sort((first, second) => compareAgendaItems(first, second, listOrder));
  const overdueTasks = activeTasks
    .filter((task) => task.due_date != null && String(task.due_date) < date)
    .map((task) => mapTask(task))
    .sort((first, second) => first.dueDate!.localeCompare(second.dueDate!) || compareAgendaItems(first, second, listOrder));
  const undatedTasks = activeTasks
    .filter((task) => task.due_date == null)
    .map((task) => mapTask(task))
    .sort((first, second) => compareAgendaItems(first, second, listOrder));
  const mappedSubtasks = subtasks.flatMap((subtask) => {
    const parent = tasksById.get(String(subtask.task_id));
    if (!parent) return [];
    return [{
      id: String(subtask.id),
      listId: String(parent.list_id),
      listName: listNames.get(String(parent.list_id)) ?? "List",
      parentTaskId: String(parent.id),
      parentTitle: cleanLine(parent.title),
      title: cleanLine(subtask.title),
      dueDate: subtask.due_date ? String(subtask.due_date) : null,
      sortOrder: Number(subtask.sort_order ?? 0),
    }];
  });
  const dueSubtasks = mappedSubtasks
    .filter((subtask) => subtask.dueDate === date)
    .sort((first, second) => compareAgendaItems(first, second, listOrder));
  const overdueSubtasks = mappedSubtasks
    .filter((subtask) => subtask.dueDate !== null && subtask.dueDate < date)
    .sort((first, second) => first.dueDate!.localeCompare(second.dueDate!) || compareAgendaItems(first, second, listOrder));
  const undatedSubtasks = mappedSubtasks
    .filter((subtask) => subtask.dueDate === null)
    .sort((first, second) => compareAgendaItems(first, second, listOrder));
  const upcomingItems: UpcomingAgendaItem[] = [
    ...activeTasks
      .filter((task) => task.due_date && String(task.due_date) > date)
      .map((task) => ({
        kind: "task" as const,
        ...mapTask(task),
        dueDate: String(task.due_date),
        parentTitle: null,
      })),
    ...mappedSubtasks
      .filter((subtask) => subtask.dueDate !== null && subtask.dueDate > date)
      .map((subtask) => ({
        kind: "subtask" as const,
        ...subtask,
        dueDate: subtask.dueDate as string,
        dueTime: null,
      })),
  ].sort((first, second) => compareUpcomingItems(first, second, listOrder)).slice(0, 3);

  return { dueTasks, dueSubtasks, overdueTasks, overdueSubtasks, upcomingItems, undatedTasks, undatedSubtasks };
}

export async function loadDailyAgendaItems(userId: string, date: string): Promise<DailyAgendaItems> {
  const { db } = getRuntime();
  // The agenda often runs before the app is opened, so create today's routine
  // days and close yesterday's first.
  const reconciled = await db.rpc("reconcile_routine_occurrences", { p_request_user_id: userId });
  if (reconciled.error) throw reconciled.error;
  const [listsResult, tasksResult, subtasksResult] = await Promise.all([
    readAllPages<Record<string, unknown>>((from, to) => db.from("lists").select("id,name,sort_order").eq("user_id", userId).is("archived_at", null).order("sort_order").order("id").range(from, to)),
    readAllPages<Record<string, unknown>>((from, to) => db.from("tasks").select("id,list_id,title,due_date,due_time,sort_order,is_completed,routine_id,occurrence_status").eq("user_id", userId).eq("is_completed", false).or("routine_id.is.null,occurrence_status.eq.pending").order("id").range(from, to)),
    readAllPages<Record<string, unknown>>((from, to) => db.from("subtasks").select("id,task_id,title,due_date,sort_order,is_completed").eq("user_id", userId).eq("is_completed", false).order("id").range(from, to)),
  ]);
  const firstError = listsResult.error ?? tasksResult.error ?? subtasksResult.error;
  if (firstError) throw firstError;
  return selectDailyAgendaItems(
    date,
    (listsResult.data ?? []) as Array<Record<string, unknown>>,
    (tasksResult.data ?? []) as Array<Record<string, unknown>>,
    (subtasksResult.data ?? []) as Array<Record<string, unknown>>,
  );
}

export async function deliverDailyAgenda(userId: string, input: DailyAgendaDeliveryInput) {
  const { db } = getRuntime();
  if (input.scheduleVersion !== undefined) {
    const preferences = await db.from("user_preferences")
      .select("daily_agenda_enabled,daily_agenda_schedule_version")
      .eq("user_id", userId)
      .maybeSingle();
    if (preferences.error) throw preferences.error;
    if (!preferences.data?.daily_agenda_enabled || Number(preferences.data.daily_agenda_schedule_version) !== input.scheduleVersion) {
      return { skipped: "obsolete_schedule", continue: false };
    }
  }

  const deliveryKey = input.deliveryKey ?? `daily-agenda:${userId}:${input.date}:poke`;
  const claim = await claimDelivery(userId, deliveryKey);
  if (!claim.delivery) return { skipped: claim.skipped, continue: true };

  let deliveryRecorded = false;
  try {
    const items = await loadDailyAgendaItems(userId, input.date);
    const message = buildDailyAgendaMessage(input.date, input.timezone, items, { test: input.test });
    const pokeReceipt = await sendPokeMessage(pokeNotificationInstruction(message), userId);
    const channelReceipts = {
      poke: { accepted: true, receipt: pokeReceipt },
    };
    const counts = {
      dueTasks: items.dueTasks.length,
      dueSubtasks: items.dueSubtasks.length,
      overdueTasks: items.overdueTasks.length,
      overdueSubtasks: items.overdueSubtasks.length,
      upcomingItems: items.upcomingItems.length,
      undatedTasks: items.undatedTasks.length,
      undatedSubtasks: items.undatedSubtasks.length,
    };
    const { error: deliveryError } = await db.from("notification_deliveries").update({
      status: "delivered",
      delivered_at: new Date().toISOString(),
      provider_receipt: { channels: channelReceipts, counts, date: input.date, test: Boolean(input.test) },
      error_code: null,
      error_message: null,
    }).eq("id", claim.delivery.id);
    if (deliveryError) throw deliveryError;
    deliveryRecorded = true;

    if (!input.test && input.scheduleVersion !== undefined) {
      const { error: preferencesError } = await db.from("user_preferences").update({
        daily_agenda_last_sent_on: input.date,
        daily_agenda_last_sent_at: new Date().toISOString(),
      }).eq("user_id", userId).eq("daily_agenda_schedule_version", input.scheduleVersion);
      if (preferencesError) throw preferencesError;
    }
    return {
      delivered: true,
      channels: {
        poke: true,
      },
      counts,
      continue: true,
    };
  } catch (error) {
    // Schedule metadata is secondary: never make a recorded delivery retryable.
    if (deliveryRecorded) throw error;
    const message = error instanceof Error ? error.message : "Daily agenda delivery failed";
    await db.from("notification_deliveries").update({
      status: "failed",
      error_message: message,
      error_code: "daily_agenda_delivery_failed",
    }).eq("id", claim.delivery.id);
    throw error;
  }
}

export function dailyAgendaScheduleFromRow(
  row: Record<string, unknown>,
  now = new Date(),
) {
  const time = String(row.daily_agenda_time ?? "06:00").slice(0, 5);
  const timezone = String(row.daily_agenda_timezone ?? "America/Chicago");
  const next = nextDailyAgendaOccurrence(now, time, timezone);
  return {
    enabled: Boolean(row.daily_agenda_enabled),
    time,
    timezone,
    scheduleVersion: Number(row.daily_agenda_schedule_version ?? 1),
    workflowRunId: row.daily_agenda_workflow_run_id ? String(row.daily_agenda_workflow_run_id).split("@")[0] : null,
    lastSentOn: row.daily_agenda_last_sent_on ? String(row.daily_agenda_last_sent_on) : null,
    lastSentAt: row.daily_agenda_last_sent_at ? String(row.daily_agenda_last_sent_at) : null,
    nextRunDate: next.localDate,
    nextRunAt: next.instant.toISOString(),
  };
}
