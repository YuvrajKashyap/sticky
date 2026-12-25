import { createHook, sleep } from "workflow";
import { getRuntime } from "../runtime";
import { dailyAgendaScheduleFromRow, deliverDailyAgenda } from "../services/daily-agenda";

/** How long after its set time a replacement run may still send today's agenda. */
const CATCH_UP_MS = 60 * 60_000;

export async function dailyAgendaWorkflow(userId: string, scheduleVersion: number, catchUp = false) {
  "use workflow";
  console.info("[dailyAgendaWorkflow] START", { userId, scheduleVersion });

  using ownership = createHook<Record<string, never>>({
    token: `sticky:daily-agenda:${userId}:${scheduleVersion}`,
  });
  const conflict = await ownership.getConflict();
  if (conflict) {
    console.info("[dailyAgendaWorkflow] DUPLICATE", { userId, scheduleVersion, ownerRunId: conflict.runId });
    return { scheduled: false, duplicateOf: conflict.runId };
  }

  for (let first = true; ; first = false) {
    const schedule = await readScheduleStep(userId, scheduleVersion, catchUp && first);
    if (!schedule) {
      console.info("[dailyAgendaWorkflow] STOP", { userId, scheduleVersion, reason: "disabled_or_obsolete" });
      return { scheduled: false, reason: "disabled_or_obsolete" };
    }

    console.info("[dailyAgendaWorkflow] SLEEP", { userId, scheduleVersion, nextRunAt: schedule.nextRunAt });
    await sleep(new Date(schedule.nextRunAt));
    let delivery: { continue?: boolean; skipped?: string | null };
    try {
      delivery = await deliverAgendaStep(userId, scheduleVersion, schedule.nextRunDate, schedule.timezone);
    } catch (error) {
      // The step already retried. Losing one morning must not end every later one.
      console.error("[dailyAgendaWorkflow] MISSED", { userId, scheduleVersion, date: schedule.nextRunDate, message: error instanceof Error ? error.message : "Unknown error" });
      continue;
    }
    if (delivery.continue === false) {
      console.info("[dailyAgendaWorkflow] STOP", { userId, scheduleVersion, reason: delivery.skipped ?? "obsolete" });
      return { scheduled: false, reason: delivery.skipped ?? "obsolete" };
    }
  }
}

async function readScheduleStep(userId: string, scheduleVersion: number, catchUp: boolean) {
  "use step";
  console.info("[readDailyAgendaSchedule] START", { userId, scheduleVersion });
  const { data, error } = await getRuntime().db.from("user_preferences")
    .select("daily_agenda_enabled,daily_agenda_time,daily_agenda_timezone,daily_agenda_schedule_version,daily_agenda_workflow_run_id,daily_agenda_last_sent_on,daily_agenda_last_sent_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("[readDailyAgendaSchedule] FAIL", { userId, scheduleVersion, message: error.message });
    throw error;
  }
  if (!data?.daily_agenda_enabled || Number(data.daily_agenda_schedule_version) !== scheduleVersion) {
    console.info("[readDailyAgendaSchedule] DONE", { userId, scheduleVersion, active: false });
    return null;
  }
  // Today's delivery key prevents a second message when it was already sent.
  const schedule = dailyAgendaScheduleFromRow(data, new Date(Date.now() - (catchUp ? CATCH_UP_MS : 0)));
  console.info("[readDailyAgendaSchedule] DONE", { userId, scheduleVersion, active: true, nextRunAt: schedule.nextRunAt });
  return schedule;
}

async function deliverAgendaStep(userId: string, scheduleVersion: number, date: string, timezone: string) {
  "use step";
  console.info("[deliverDailyAgenda] START", { userId, scheduleVersion, date, timezone });
  try {
    const result = await deliverDailyAgenda(userId, { date, timezone, scheduleVersion });
    console.info("[deliverDailyAgenda] DONE", { userId, scheduleVersion, date, result });
    return result;
  } catch (error) {
    console.error("[deliverDailyAgenda] FAIL", {
      userId,
      scheduleVersion,
      date,
      message: error instanceof Error ? error.message : "Unknown daily agenda error",
    });
    throw error;
  }
}
