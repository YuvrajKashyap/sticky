import { z } from "zod";

/** Named IANA zones only: Postgres reads bare offsets such as "+05:00" with the opposite sign. */
export function isNamedTimeZone(value: string): boolean {
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z.string().trim().min(1).max(100)
  .refine(isNamedTimeZone, "Use a valid IANA timezone, such as America/Chicago.");
