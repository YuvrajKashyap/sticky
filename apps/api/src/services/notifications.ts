import { isActiveOccurrence, reminderDeliveryKey } from "@sticky/domain";
import { mapTaskRow } from "@sticky/data";
import { getRuntime } from "../runtime";

const DELIVERY_STALE_AFTER_MS = 5 * 60_000;
const MAX_REMINDER_ATTEMPTS = 5;
/** A reminder this late is noise, not a reminder. */
const REMINDER_EXPIRES_AFTER_MS = 48 * 60 * 60_000;

/** Reserve one delivery so parallel workers and retries send at most one message at a time. */
export async function claimDelivery(userId: string, deliveryKey: string, reminderId: string | null = null) {
  const { db } = getRuntime();
  const attempt = await db.from("notification_deliveries").insert({
    user_id: userId,
    reminder_id: reminderId,
    channel: "poke",
    delivery_key: deliveryKey,
    status: "delivering",
    attempt_count: 1,
  }).select("id,status,attempt_count,updated_at").maybeSingle();

  if (!attempt.error && attempt.data) return { delivery: attempt.data, skipped: null };
  if (attempt.error?.code !== "23505") throw attempt.error ?? new Error("Could not start this delivery.");

  const existingResult = await db.from("notification_deliveries")
    .select("id,status,attempt_count,updated_at")
    .eq("delivery_key", deliveryKey)
    .maybeSingle();
  if (existingResult.error) throw existingResult.error;
  const existing = existingResult.data;
  if (!existing) throw new Error("Sticky could not recover this delivery record.");
  if (existing.status === "delivered") return { delivery: null, skipped: "already_delivered" as const };
  const updatedAt = Date.parse(String(existing.updated_at));
  if (existing.status === "delivering" && Number.isFinite(updatedAt) && Date.now() - updatedAt < DELIVERY_STALE_AFTER_MS) {
    return { delivery: null, skipped: "already_delivering" as const };
  }

  const claim = await db.from("notification_deliveries").update({
    status: "delivering",
    attempt_count: Number(existing.attempt_count ?? 0) + 1,
    error_code: null,
    error_message: null,
  }).eq("id", existing.id).eq("updated_at", existing.updated_at)
    .select("id,status,attempt_count,updated_at").maybeSingle();
  if (claim.error) throw claim.error;
  return claim.data ? { delivery: claim.data, skipped: null } : { delivery: null, skipped: "claimed_elsewhere" as const };
}

export async function deliverReminder(reminderId: string, expectedRemindAt: string) {
  const { db } = getRuntime();
  const { data: reminder, error: reminderError } = await db.from("task_reminders").select("*,tasks(*)").eq("id", reminderId).maybeSingle();
  // A failed lookup must remain retryable, not complete the workflow as obsolete.
  if (reminderError) throw reminderError;
  if (!reminder || reminder.status !== "scheduled" || Date.parse(reminder.remind_at) !== Date.parse(expectedRemindAt)) return { skipped: "obsolete" };
  // Saving a workflow id also bumps the record version, so match on what
  // matters: still scheduled, for the same moment.
  const settle = async (values: Record<string, unknown>) => {
    const { error } = await db.from("task_reminders").update(values)
      .eq("id", reminder.id).eq("status", "scheduled").eq("remind_at", reminder.remind_at);
    if (error) throw error;
  };
  const task = reminder.tasks as Record<string, unknown>;
  if (!isActiveOccurrence(mapTaskRow(task))) {
    await settle({ status: "cancelled" });
    return { skipped: "inactive_occurrence" };
  }
  if (Date.now() - Date.parse(reminder.remind_at) > REMINDER_EXPIRES_AFTER_MS) {
    await settle({ status: "failed", last_error: "This reminder was more than two days late, so Sticky did not send it." });
    return { skipped: "expired" };
  }

  // Poke is the only delivery channel; older rows may still name another.
  const claim = await claimDelivery(reminder.user_id, reminderDeliveryKey(reminder.id, reminder.remind_at, "poke"), reminder.id);
  if (claim.skipped === "already_delivered") {
    await settle({ status: "delivered" });
    return { skipped: claim.skipped };
  }
  if (!claim.delivery) return { skipped: claim.skipped };

  let receipt: Record<string, unknown>;
  try {
    receipt = await sendPokeMessage(
      pokeNotificationInstruction(
        `Reminder: ${String(task.title)}\n\nOpen Sticky: ${process.env.NEXT_PUBLIC_SITE_URL}/?task=${String(task.id)}`,
      ),
      reminder.user_id,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Delivery failed";
    await db.from("notification_deliveries").update({ status: "failed", error_message: message }).eq("id", claim.delivery.id);
    const exhausted = Number(claim.delivery.attempt_count) >= MAX_REMINDER_ATTEMPTS;
    await settle({ last_error: message, ...(exhausted ? { status: "failed" } : {}) });
    throw new Error(`Reminder delivery failed (poke: ${message}).`);
  }
  const recorded = await db.from("notification_deliveries")
    .update({ status: "delivered", delivered_at: new Date().toISOString(), provider_receipt: receipt })
    .eq("id", claim.delivery.id);
  if (recorded.error) console.error("Sticky could not record a delivered reminder", { reminderId: reminder.id, error: recorded.error });
  await settle({ status: "delivered", last_error: null });
  return { results: [{ channel: "poke", status: "delivered" }] };
}

/** Deliver reminders whose own workflow never ran. One bad reminder never blocks the rest. */
export async function deliverDueReminders(options: { limit?: number } = {}) {
  const { data, error } = await getRuntime().db.from("task_reminders").select("id,remind_at")
    .eq("status", "scheduled").lte("remind_at", new Date().toISOString())
    .order("remind_at").order("id").limit(options.limit ?? 100);
  if (error) throw error;
  const outcome = { processed: 0, delivered: 0, skipped: 0, failed: 0 };
  for (const reminder of data ?? []) {
    outcome.processed += 1;
    try {
      const result = await deliverReminder(reminder.id, reminder.remind_at);
      if ("skipped" in result) outcome.skipped += 1;
      else outcome.delivered += 1;
    } catch (deliveryError) {
      outcome.failed += 1;
      console.error("Sticky could not deliver a due reminder", { reminderId: reminder.id, error: deliveryError });
    }
  }
  return outcome;
}

export function pokeNotificationInstruction(notification: string) {
  return [
    "Reply in my current Poke conversation now with exactly the Sticky notification below.",
    "This is a notification delivery request. Do not use any tools, modify anything, or ask a follow-up question.",
    "",
    notification,
  ].join("\n");
}

export function pokeApiPayload(message: string) {
  return { message };
}

export function pokeApiRequestInit(token: string, message: string): RequestInit {
  return {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(pokeApiPayload(message)),
  };
}

/** POKE_API_KEY belongs to one person, so nobody else's data may be sent with it. */
export async function canSendThroughPoke(userId: string) {
  const { data, error } = await getRuntime().db.from("users").select("role,is_active").eq("id", userId).maybeSingle();
  if (error) throw error;
  return data?.role === "owner" && data.is_active === true;
}

export async function sendPokeMessage(
  message: string,
  userId: string,
) {
  const token = process.env.POKE_API_KEY;
  if (!token) throw new Error("Poke delivery is not configured.");
  if (!await canSendThroughPoke(userId)) throw new Error("Only the Sticky owner's account can send through Poke.");
  const { data: credential, error } = await getRuntime().db.from("api_credentials")
    .select("provider_user_id")
    .eq("user_id", userId)
    .eq("provider", "poke")
    .is("revoked_at", null)
    .not("provider_user_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!credential?.provider_user_id) throw new Error("Poke is not linked to this Sticky account.");
  const response = await fetch(
    "https://poke.com/api/v1/inbound/api-message",
    pokeApiRequestInit(token, message),
  );
  if (!response.ok) throw new Error(`Poke returned ${response.status}.`);
  const receipt = await response.json() as Record<string, unknown>;
  if (receipt.success !== true) throw new Error("Poke did not accept the message.");
  return receipt;
}
