import { expect, it } from "vitest";
import type { CalendarEventDto } from "@sticky/contracts";
import { expandCalendarEvents, validateCalendarRecurrence } from "./calendar-recurrence";

const schedule = { allDay: false, startAt: "2026-08-24T13:30:00Z", endAt: "2026-08-24T14:45:00Z", startDate: null, endDate: null, timezone: "America/Chicago" };
it("rejects invalid intervals before they can stall calendar reads", () => {
  for (const recurrence of [["FREQ=DAILY;INTERVAL=-1"], ["FREQ=DAILY;INTERVAL=0"], ["FREQ=SECONDLY"]]) {
    expect(() => validateCalendarRecurrence({ ...schedule, recurrence })).toThrow();
  }
});
it("accepts standard RRULE components in any order", () => {
  expect(() => validateCalendarRecurrence({ ...schedule, recurrence: ["RRULE:BYDAY=MO,WE;FREQ=WEEKLY;COUNT=10"] })).not.toThrow();
});

it.each([
  "RRULE:FREQ=DAILY;FREQ=SECONDLY",
  "RRULE:FREQ=DAILY;INTERVAL=1;INTERVAL=0",
  "RRULE:FREQ=DAILY;INTERVAL=1;INTERVAL=-1",
  "EXRULE:FREQ=DAILY;FREQ=SECONDLY",
  "RRULE:FREQ=DAILY;INTERVAL=999999999999999999999999999",
])("rejects ambiguous or unsafe repeat components: %s", (line) => {
  expect(() => validateCalendarRecurrence({ ...schedule, recurrence: [line] })).toThrow();
});

it("continues accepting legacy split repeat components", () => {
  expect(() => validateCalendarRecurrence({ ...schedule, recurrence: ["FREQ=WEEKLY", "BYDAY=MO,WE", "COUNT=10"] })).not.toThrow();
});

const holiday = {
  id: "holiday", allDay: true, startAt: null, endAt: null, startDate: "2026-12-25", endDate: "2026-12-26",
  timezone: "America/Chicago", recurrence: [], status: "confirmed", parentEventId: null, originalStartAt: null,
} as unknown as CalendarEventDto;

it.each([
  ["the evening before", "2026-12-24T18:00:00-06:00", "2026-12-25T00:00:00-06:00", 0],
  ["the morning of", "2026-12-25T00:00:00-06:00", "2026-12-25T06:00:00-06:00", 1],
  // 19:00 to midnight in Chicago is already December 26 in UTC.
  ["the evening of", "2026-12-25T19:00:00-06:00", "2026-12-26T00:00:00-06:00", 1],
  ["the next day", "2026-12-26T00:00:00-06:00", "2026-12-27T00:00:00-06:00", 0],
])("puts an all-day event on its own local day: %s", (_label, from, to, count) => {
  expect(expandCalendarEvents([holiday], { from, to })).toHaveLength(count);
});

it("uses the asker's timezone for all-day events when given", () => {
  const range = { from: "2026-12-25T00:00:00+09:00", to: "2026-12-26T00:00:00+09:00" };
  expect(expandCalendarEvents([{ ...holiday, startDate: "2026-12-24", endDate: "2026-12-25" }], { ...range, timezone: "Asia/Tokyo" })).toHaveLength(0);
  expect(expandCalendarEvents([holiday], { ...range, timezone: "Asia/Tokyo" })).toHaveLength(1);
});
