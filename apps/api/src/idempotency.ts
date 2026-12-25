import { createHash } from "node:crypto";
import type { ActorContext } from "@sticky/contracts";
import { requireIdempotency, StickyDomainError } from "@sticky/domain";
import { getRuntime } from "./runtime";

type StoredResult<T> = { value: T; replayed: boolean };
type Options<T> = {
  /** What to keep for replays. Leave secrets out: this row outlives the response. */
  stored?: (value: T) => unknown;
};
const LOCK_MS = 2 * 60_000;
const REPLAY_MS = 24 * 60 * 60_000;

function fingerprint(route: string, body: unknown): string {
  return createHash("sha256").update(`${route}:${JSON.stringify(body)}`).digest("hex");
}

export async function idempotent<T>(
  actor: ActorContext,
  route: string,
  body: unknown,
  operation: () => Promise<T>,
  options: Options<T> = {},
): Promise<StoredResult<T>> {
  const key = requireIdempotency(actor);
  const requestFingerprint = fingerprint(route, body);
  const { db } = getRuntime();
  const now = Date.now();
  const reservation = {
    request_fingerprint: requestFingerprint,
    locked_until: new Date(now + LOCK_MS).toISOString(),
    expires_at: new Date(now + REPLAY_MS).toISOString(),
  };
  const { data: inserted, error } = await db.from("idempotency_records").insert({
    user_id: actor.userId, actor_id: actor.actorId, idempotency_key: key, ...reservation,
  }).select("id").maybeSingle();

  let recordId = inserted?.id as string | undefined;
  if (error?.code === "23505") {
    const { data: existing, error: readError } = await db.from("idempotency_records").select("*")
      .eq("user_id", actor.userId).eq("actor_id", actor.actorId).eq("idempotency_key", key).maybeSingle();
    if (readError || !existing) throw new StickyDomainError("conflict", "An identical request is still being processed.", 409);
    const expired = Date.parse(existing.expires_at) <= now;
    if (!expired) {
      if (existing.request_fingerprint !== requestFingerprint) {
        throw new StickyDomainError("conflict", "That idempotency key was already used for a different request.", 409);
      }
      if (existing.completed_at) return { value: existing.response_body as T, replayed: true };
    }
    const abandoned = !existing.completed_at && Date.parse(existing.locked_until) <= now;
    // Only one caller can take over: the update matches the lock it just read.
    const takeover = expired || abandoned
      ? await db.from("idempotency_records")
        .update({ ...reservation, completed_at: null, response_status: null, response_body: null })
        .eq("id", existing.id).eq("locked_until", existing.locked_until).select("id").maybeSingle()
      : null;
    if (!takeover?.data) throw new StickyDomainError("conflict", "An identical request is still being processed.", 409);
    recordId = takeover.data.id;
  } else if (error || !inserted) {
    throw new StickyDomainError("internal_error", "Sticky could not reserve this request.", 500);
  }

  let value: T;
  try {
    value = await operation();
  } catch (operationError) {
    const released = await db.from("idempotency_records").delete().eq("id", recordId);
    if (released.error) console.error("Sticky could not release a failed request", { requestId: actor.requestId, error: released.error });
    throw operationError;
  }

  // The change is saved. Report success even if the replay record is not.
  const completion = {
    response_status: 200,
    response_body: options.stored ? options.stored(value) : value,
    completed_at: new Date().toISOString(),
  };
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const saved = await db.from("idempotency_records").update(completion).eq("id", recordId);
      if (!saved.error) break;
      throw saved.error;
    } catch (completionError) {
      if (attempt === 2) console.error("Sticky could not record a completed request", { requestId: actor.requestId, error: completionError });
    }
  }
  return { value, replayed: false };
}
