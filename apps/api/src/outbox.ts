import { start } from "workflow/api";
import { outboxWorkflow } from "./workflows/outbox";

/** Queued events stay in the database, so a failed start only delays them until the next change. */
export async function startOutbox(userId: string) {
  if (process.env.WORKFLOW_ENABLED === "false") return;
  try {
    await start(outboxWorkflow, [userId]);
  } catch (error) {
    console.error("Sticky could not start outbox delivery", { userId, error });
  }
}
