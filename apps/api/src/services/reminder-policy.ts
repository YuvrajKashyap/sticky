import { isActiveOccurrence } from "@sticky/domain";
import type { ActorContext, CreateReminderInput, ReminderDto, TaskDto } from "@sticky/contracts";
import {
  resolveReminderTime,
} from "@sticky/domain";
import { start } from "workflow/api";
import { getRuntime } from "../runtime";
import { reminderWorkflow } from "../workflows/reminder";

function sameInstant(left: string, right: Date) {
  return new Date(left).getTime() === right.getTime();
}

export async function scheduleReminderWorkflow(reminder: Pick<ReminderDto, "id" | "remindAt">) {
  if (process.env.WORKFLOW_ENABLED === "false") return null;
  try {
    const run = await start(reminderWorkflow, [reminder.id, reminder.remindAt]);
    const { error } = await getRuntime().db.from("task_reminders")
      .update({ workflow_run_id: run.runId })
      .eq("id", reminder.id);
    if (error) throw error;
    return run.runId;
  } catch (error) {
    // The reminder itself is saved; recoverReminders starts it again later.
    console.error("Sticky could not start a reminder workflow", { reminderId: reminder.id, error });
    return null;
  }
}

/**
 * Restart reminders that are overdue or never got a workflow. Delivery claims
 * make a duplicate start harmless.
 */
export async function recoverReminders(options: { userId?: string; limit?: number } = {}) {
  if (process.env.WORKFLOW_ENABLED === "false") return 0;
  const now = Date.now();
  // A healthy workflow needs a moment to deliver or to save its id.
  const settled = new Date(now - 2 * 60_000).toISOString();
  let query = getRuntime().db.from("task_reminders").select("id,remind_at").eq("status", "scheduled")
    .or(`remind_at.lte.${settled},and(workflow_run_id.is.null,updated_at.lte.${settled})`);
  if (options.userId) query = query.eq("user_id", options.userId);
  const { data, error } = await query.order("remind_at").limit(options.limit ?? 50);
  if (error) throw error;
  for (const reminder of data ?? []) await scheduleReminderWorkflow({ id: reminder.id, remindAt: reminder.remind_at });
  return data?.length ?? 0;
}

const lastRecovery = new Map<string, number>();

/** Loading the workspace doubles as a frequent, bounded recovery check. */
export async function recoverRemindersOnLoad(userId: string) {
  const now = Date.now();
  if (now - (lastRecovery.get(userId) ?? 0) < 5 * 60_000) return;
  if (lastRecovery.size >= 1000) lastRecovery.clear();
  lastRecovery.set(userId, now);
  try {
    await recoverReminders({ userId, limit: 5 });
  } catch (error) {
    console.error("Sticky could not check for missed reminders", { userId, error });
  }
}

/** For use after a change is saved: a reminder problem must not report the change as failed. */
export async function syncTaskReminder(actor: ActorContext, taskId: string) {
  try {
    return await reconcileTaskReminder(actor, taskId);
  } catch (error) {
    console.error("Sticky saved a task but could not update its reminder", { taskId, requestId: actor.requestId, error });
    return { action: "deferred" as const };
  }
}

async function rescheduleRelativeReminder(
  actor: ActorContext,
  task: TaskDto,
  reminder: ReminderDto,
) {
  const input: CreateReminderInput = {
    kind: "relative",
    relativeMinutes: reminder.relativeMinutes!,
    channels: ["poke"],
  };
  const remindAt = resolveReminderTime(input, task);
  if (sameInstant(reminder.remindAt, remindAt) && reminder.channels.length === 1 && reminder.channels[0] === "poke") {
    return { reminder, workflowRunId: null, action: "unchanged" as const };
  }
  const updated = await getRuntime().repository.rescheduleReminder(
    actor,
    reminder.id,
    input,
    remindAt,
    { isDefault: reminder.isDefault },
  );
  return {
    reminder: updated,
    workflowRunId: await scheduleReminderWorkflow(updated),
    action: "rescheduled" as const,
  };
}

export async function reconcileTaskReminder(actor: ActorContext, taskId: string) {
  const repository = getRuntime().repository;
  const [task, scheduled] = await Promise.all([
    repository.getTask(actor, taskId),
    repository.listScheduledReminders(actor, taskId),
  ]);

  if (!isActiveOccurrence(task)) {
    const cancelledReminderIds = await repository.cancelScheduledReminders(actor, taskId);
    return { action: "cancelled" as const, cancelledReminderIds };
  }

  const explicit = scheduled.find((reminder) => !reminder.isDefault);
  if (explicit) {
    await repository.cancelScheduledReminders(actor, taskId, { onlyDefault: true });
    if (explicit.kind === "relative") {
      if (!task.dueDate || !task.dueTime) {
        const cancelledReminderIds = await repository.cancelScheduledReminders(actor, taskId);
        return { action: "cancelled" as const, cancelledReminderIds };
      }
      return rescheduleRelativeReminder(actor, task, explicit);
    }
    if (explicit.channels.length !== 1 || explicit.channels[0] !== "poke") {
      const input: CreateReminderInput = {
        kind: "absolute",
        remindAt: explicit.remindAt,
        channels: ["poke"],
      };
      const updated = await repository.rescheduleReminder(
        actor,
        explicit.id,
        input,
        new Date(explicit.remindAt),
      );
      return {
        action: "rescheduled" as const,
        reminder: updated,
        workflowRunId: await scheduleReminderWorkflow(updated),
      };
    }
    return { action: "unchanged" as const, reminder: explicit, workflowRunId: null };
  }

  const cancelledReminderIds = await repository.cancelScheduledReminders(actor, taskId, { onlyDefault: true });
  return { action: "disabled" as const, cancelledReminderIds };
}

export async function replaceTaskReminder(
  actor: ActorContext,
  taskId: string,
  input: CreateReminderInput,
) {
  const repository = getRuntime().repository;
  const task = await repository.getTask(actor, taskId);
  const normalizedInput: CreateReminderInput = { ...input, channels: ["poke"] };
  const remindAt = resolveReminderTime(normalizedInput, task);
  const reminder = await repository.replaceReminder(actor, taskId, normalizedInput, remindAt);
  return {
    reminder,
    workflowRunId: await scheduleReminderWorkflow(reminder),
  };
}
