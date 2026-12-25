import { describe, expect, it } from "vitest";
import { createCalendarEventSchema, createTaskSchema, recurrenceScheduleSchema, timeZoneSchema, updateCalendarEventSchema, updateTaskSchema } from "./index";

describe("timezones", () => {
  it.each(["America/Chicago", "UTC", "Asia/Kolkata", "Europe/London"])("accepts %s", (zone) => {
    expect(timeZoneSchema.parse(zone)).toBe(zone);
  });

  it.each(["", "Mars/Olympus", "+05:00", "America/Chicago; drop", "Central Time"])("rejects %j", (zone) => {
    expect(timeZoneSchema.safeParse(zone).success).toBe(false);
  });

  it("is enforced by every schema that stores one", () => {
    const issues = [createTaskSchema, updateTaskSchema, recurrenceScheduleSchema, createCalendarEventSchema, updateCalendarEventSchema]
      .map((schema) => schema.safeParse({ timezone: "Mars/Olympus", allDay: true }).error?.issues.some((issue) => issue.path.includes("timezone")));
    expect(issues).toEqual([true, true, true, true, true]);
  });
});
